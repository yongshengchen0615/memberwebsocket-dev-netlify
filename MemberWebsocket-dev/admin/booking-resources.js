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
    technicianOrder: null,
    restoringTechnicianId: '',
    disablingTechnicianId: '',
    initialized: false,
    applicants: [],
    applicantsScope: '',
    assignmentAttempt: null,
    refreshAfterProvision: false,
    lifecycleAttempt: null,
    lifecycleBusy: false,
    stopAvailability: null,
    profileSetupPending: false,
    stagedAvailability: null,
    stopTechnicianEditorPage: null,
    technicianOpener: null,
    draftRosterContext: null,
    normalDraftRoster: null,
    technicianEditor: null,
    technicianAccessRevision: 0,
  };

  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';

  const merchantBooking = () => Boolean(window.BusinessContext?.slug || state.config?.business);

  const merchantTechnicianContext=()=>merchantBooking()||window.BusinessWorkspace?.hasTechnicianMerchantScope?.()===true;

  function technicianOperationsAvailable() {
    return bookingGranted() && (!merchantTechnicianContext() ||
      window.BusinessWorkspace?.allowsTechnicianOperations?.() === true);
  }
  function rosterEditable() {
    return technicianOperationsAvailable() && (merchantTechnicianContext()
      ? window.BusinessWorkspace?.canManageTechnicianRoster?.() === true
      : window.BusinessWorkspace?.canManageTechnicianRoster?.() !== false);
  }
  function bookingGranted() { return window.BusinessWorkspace?.allows?.('booking') !== false; }

  const ids = {
    section: 'bookingAdminResourceSettings',
    message: 'bookingAdminResourceMessage',
    settingsForm: 'bookingAdminPartySizeForm',
    maxPartySize: 'bookingAdminMaxPartySize',
    primaryTechnician: 'bookingAdminPrimaryTechnician',
    allowMemberOnsiteFemale: 'bookingAdminAllowMemberOnsiteFemale',
    allowMemberOnsiteGeneral: 'bookingAdminAllowMemberOnsiteGeneral',
    settingsSave: 'bookingAdminSavePartySizeButton',
    technicianForm: 'bookingAdminTechnicianForm',
    technicianId: 'bookingAdminTechnicianId',
    technicianExpectedUpdatedAt: 'bookingAdminTechnicianExpectedUpdatedAt',
    technicianName: 'bookingAdminTechnicianName',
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
    window.addEventListener('booking-admin:technicians-revoke', () => {
      state.technicianAccessRevision++;
      const parked = Boolean(state.draftRosterContext?.allowed());
      if(!parked) {
        document.getElementById(ids.technicianForm)?.reset();
        document.getElementById(ids.technicianServices)?.replaceChildren();
        closeTechnicianModal(true);
      }
      if(state.data)state.data.technicians=[];
      renderPrimaryOptions();
      renderTechnicians();
    });
    window.addEventListener('member-admin:features-updated', () => {
      if (!bookingGranted()) {
        if(normalDraftAllowed()){
          // Root-only parked settings must survive unrelated feature refreshes.
          state.data=null;state.applicants=[];state.applicantsScope='';renderTechnicians();
        }else clearRevokedTechnicianData();
        return;
      }
      const form=document.getElementById(ids.technicianForm);
      const editor=state.technicianEditor;
      const revoked=editor
        ? editor.key !== technicianEditorAccess().key
        : form?.dataset.technicianEditorMode==='create' && !rosterEditable();
      if (revoked && !state.draftRosterContext) {
        form?.reset();
        document.getElementById(ids.technicianServices)?.replaceChildren();
        closeTechnicianModal(true);
      }
      renderTechnicians();
      if (state.idToken && !state.loading) void refresh(false);
    });
    document.addEventListener('technician-applications-updated', ({ detail }) => {
      const business = String(window.BusinessContext?.slug || state.config?.business || '');
      if (!bookingGranted() || !business || detail?.business !== business || !Array.isArray(detail.applicants)) return;
      const currentBindings = rosterLineBindingSignature(business);
      state.applicantsScope = detail.unavailable === true ? '' : business;
      state.applicants = detail.applicants.filter(applicant => typeof applicant?.id === 'string' && applicant.id);
      renderLinkedTechnician();
      if (!state.lifecycleBusy && currentBindings !== rosterLineBindingSignature(business)) {
        renderTechnicians();
      }
    });
    window.addEventListener('booking-admin:technician-provisioned',({detail})=>{
      const business=String(window.BusinessContext?.slug || state.config?.business || '');
      if(!bookingGranted()||!business||detail?.business!==business)return;
      if(state.loading)state.refreshAfterProvision=true;
      else if(state.idToken)void refresh(false);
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
        <form id="${ids.settingsForm}" class="booking-admin-resource-box booking-admin-policy-form hidden" hidden novalidate>
          <div class="booking-admin-policy-heading">
            <strong>預約成立條件</strong>
            <small id="bookingAdminPrimaryPolicyIntro">活動專屬技師是否必選，由下方選單決定。</small>
          </div>
          <label class="booking-admin-resource-toggle booking-admin-policy-toggle">
            <input id="${ids.allowMemberOnsiteGeneral}" type="checkbox" aria-describedby="bookingAdminMemberOnsiteGeneralHint" disabled>
            <span><strong>允許現場安排</strong><small id="bookingAdminMemberOnsiteGeneralHint">適用於不需指定女性技師的服務。可與下方設定同時開啟。</small></span>
          </label>
          <label class="booking-admin-resource-toggle booking-admin-policy-toggle">
            <input id="${ids.allowMemberOnsiteFemale}" type="checkbox" aria-describedby="bookingAdminMemberOnsiteHint" checked disabled>
            <span><strong>允許現場安排女技師</strong><small id="bookingAdminMemberOnsiteHint">僅限女性顧客預約指定由女性技師服務的項目。關閉後，用戶只能選擇有空且可服務的技師。</small></span>
          </label>
          <div class="booking-admin-policy-fields">
            <label id="bookingAdminLegacyPrimaryField">活動專屬技師
              <select id="${ids.primaryTechnician}" aria-label="活動專屬技師" aria-describedby="bookingAdminPrimaryRequirementHint bookingAdminPrimaryRewardHint"></select>
              <small id="bookingAdminPrimaryRequirementHint">選擇活動專屬技師後，新預約至少一位須選該技師。</small>
            </label>
            <fieldset id="bookingAdminActivityExclusiveTechnicians" class="booking-admin-exclusive-list" aria-describedby="bookingAdminActivityExclusiveHint" hidden>
              <legend>活動專屬技師</legend>
              <div data-activity-exclusive-choices></div>
              <small id="bookingAdminActivityExclusiveHint"></small>
            </fieldset>
            <label>每筆預約最多人數
              <span class="booking-admin-policy-number">
                <input id="${ids.maxPartySize}" type="number" min="1" max="10" step="1" value="1" inputmode="numeric" aria-label="每筆預約最多人數" aria-describedby="bookingAdminPartySizeHint" required>
                <span aria-hidden="true">人</span>
              </span>
              <small id="bookingAdminPartySizeHint">可設定 1–10 人。</small>
            </label>
          </div>
          <p id="bookingAdminPrimaryRewardHint" class="booking-admin-policy-note"><strong>回饋計算</strong>只有活動專屬技師的服務列入集點與會員服務時間；其他技師或現場安排不列入。</p>
          <div class="booking-admin-policy-actions">
            <p data-resource-policy-note>儲存後套用於新建及修改預約。<br>既有預約不會自動改寫。</p>
            <button id="${ids.settingsSave}" class="button button-dark" type="submit">儲存預約設定</button>
          </div>
        </form>
      </div>

      <details class="booking-admin-resource-box booking-admin-leave-policy hidden" data-technician-leave-policy hidden>
        <summary>
          <strong>技師排休限制</strong><span data-leave-summary>尚未載入</span>
          <small data-leave-overview hidden></small>
        </summary>
        <p class="booking-admin-leave-description">只限制技師自己新增或取消休假。管理端仍可調整，不影響既有休假與預約。</p>
        <p data-leave-activation hidden>可預存設定，開通預約與技師功能後才生效。</p>
        <form data-leave-form class="booking-admin-form" novalidate hidden>
          <fieldset data-leave-fields class="booking-admin-leave-fields" aria-label="技師排休規則">
            <label class="booking-admin-leave-toggle"><input type="checkbox" name="enabled"><span>啟用技師排休限制</span></label>
            <p data-leave-saved hidden></p>
            <p data-leave-effective>停用時仍會保留以下設定。</p>
            <section class="booking-admin-leave-card" aria-labelledby="bookingLeaveWindowsHeading">
              <h4 id="bookingLeaveWindowsHeading">1. 什麼時候可以自行排休</h4>
              <label class="booking-admin-leave-toggle"><input type="checkbox" name="restrictWindows"><span>只在下列開放時段可排休</span></label>
              <p>可新增多組開放時段。開始與截止都以台灣時間（UTC+8）為準。勾選但未新增時段，表示暫不開放。</p>
              <p data-leave-empty="window">尚無開放時段。</p>
              <div data-leave-windows></div>
              <button type="button" class="button button-outline" data-leave-add-window>新增排休開放時段</button>
            </section>
            <section class="booking-admin-leave-card" aria-labelledby="bookingLeaveHorizonHeading">
              <h4 id="bookingLeaveHorizonHeading">2. 最多能排到多久以後</h4>
              <label>最多可排幾個月
                <input type="number" name="maxMonths" min="1" max="24" step="1" inputmode="numeric" aria-describedby="bookingLeaveMonthsHint bookingLeaveMonthsError">
              </label>
              <p id="bookingLeaveMonthsHint">以曆月計算，1 表示可排到下個月底。可填 1–24，留空不限制月份。</p>
              <p id="bookingLeaveMonthsError" class="booking-admin-leave-error" hidden></p>
            </section>
            <section class="booking-admin-leave-card" aria-labelledby="bookingLeaveQuotaHeading">
              <h4 id="bookingLeaveQuotaHeading">3. 各上班時段最多幾位休假</h4>
              <p>按每天的相同班別分開計算，跨夜以開始日為準。填 0 表示該班不開放休假。</p>
              <p data-leave-empty="quota">尚無班別人數限制。</p>
              <p data-leave-no-shift hidden>目前沒有已設定的上班時段，請先儲存技師班表。</p>
              <p data-leave-legacy hidden></p>
              <div data-leave-quotas></div>
              <button type="button" class="button button-outline" data-leave-add-quota>新增時段人數限制</button>
            </section>
            <button type="submit" class="button button-dark">儲存排休設定</button>
          </fieldset>
        </form>
        <p data-leave-status role="status" aria-live="polite"></p>
        <button type="button" class="button button-outline" data-leave-reload>重新載入排休設定</button>
        <div class="booking-admin-leave-discard" data-leave-discard role="group" aria-labelledby="bookingLeaveDiscardLabel" hidden>
          <p id="bookingLeaveDiscardLabel">排休設定尚未儲存。要放棄修改並重新載入嗎？</p>
          <button type="button" class="button button-outline" data-leave-keep>保留修改</button>
          <button type="button" class="button button-outline" data-leave-confirm-reload>放棄修改並載入</button>
        </div>
      </details>
      <div id="${ids.message}" class="form-message hidden" role="status" aria-live="polite"></div>
      <div class="booking-admin-resource-list-heading">
        <div><strong>技師清單</strong></div>
        <button id="${ids.technicianNew}" class="button button-dark hidden" type="button" hidden>＋ 新增技師</button>
      </div>
      <div class="booking-admin-technician-tabs" role="tablist" aria-label="技師狀態">
        <button id="${ids.technicianActiveTab}" class="booking-admin-technician-tab active" type="button" role="tab" aria-selected="true" data-tab="active">
          已公開 <span id="${ids.technicianActiveCount}">0</span>
        </button>
        <button id="${ids.technicianDisabledTab}" class="booking-admin-technician-tab" type="button" role="tab" aria-selected="false" data-tab="disabled">
          已停用 <span id="${ids.technicianDisabledCount}">0</span>
        </button>
      </div>
      <div id="bookingAdminTechnicianOrder" hidden>
        <p id="bookingAdminTechnicianOrderHint" data-order-hint>上下拖曳把手或點選上移、下移，也可用鍵盤 ↑ ↓ 調整。</p>
        <p id="bookingAdminTechnicianOrderStatus" role="status" aria-live="polite"></p>
        <div data-order-controls hidden>
          <button type="button" class="button button-dark" data-order-save>儲存排序</button>
          <button type="button" class="button button-outline" data-order-reset>恢復排序</button>
        </div>
      </div>
      <div id="${ids.technicianList}" class="booking-admin-technician-list" role="tabpanel"></div>
      <div id="${ids.technicianEmpty}" class="empty-state compact hidden">
        <span aria-hidden="true">○</span><p id="${ids.technicianEmptyText}">目前沒有已公開的技師。</p>
      </div>`;

    host.appendChild(section);
    bindTechnicianOrder(section);
    bindLeavePolicy(section.querySelector('[data-technician-leave-policy]'));
    mountClosedTechnicianScheduling(host.closest('#technicianRosterRoot'));
    mountNormalRootDraftRoster();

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
            <div class="booking-admin-technician-heading-copy"><p class="kicker">Technician editor</p><h2 id="${ids.technicianTitle}">新增技師</h2><p>設定基本資料、可服務項目與公開狀態。</p><div id="bookingAdminTechnicianLineName" class="booking-admin-technician-line-name" role="status" hidden></div></div>
            <button id="${ids.technicianModalClose}" class="booking-admin-modal-close" type="button" aria-label="關閉">×</button>
          </div>

          <div class="booking-admin-technician-editor-scroll">
          <form id="${ids.technicianForm}" class="booking-admin-form booking-admin-technician-modal-form" novalidate>
            <input id="${ids.technicianId}" type="hidden">
            <input id="${ids.technicianExpectedUpdatedAt}" type="hidden">
            <section id="bookingAdminTechnicianIdentity" class="booking-admin-technician-section" aria-labelledby="bookingAdminTechnicianIdentityHeading">
              <div class="booking-admin-technician-section-heading">
                <h3 id="bookingAdminTechnicianIdentityHeading">基本資料</h3>
                <span>01</span>
              </div>
              <div class="booking-admin-form-grid booking-admin-technician-identity-fields">
                <label>技師名稱
                  <input id="${ids.technicianName}" type="text" maxlength="80" placeholder="例如：小林" required>
                </label>
              </div>
              <div id="bookingAdminTechnicianUnlink" hidden></div>
              <div id="bookingAdminTechnicianAssignment" class="booking-admin-technician-assignment" hidden>
                <label for="bookingAdminTechnicianApplicant">分配已核准的 LINE 帳號</label>
                <select id="bookingAdminTechnicianApplicant" aria-describedby="bookingAdminTechnicianAssignmentHint">
                  <option value="">不變更 LINE 分配</option>
                </select>
                <small id="bookingAdminTechnicianAssignmentHint"></small>
                <label id="bookingAdminTechnicianReplacement" hidden>
                  <input type="checkbox" id="bookingAdminTechnicianConfirmReplacement">
                  <span>我確認要更換 LINE 帳號，並移除原上班時間與休假。</span>
                </label>
              </div>
              <label class="booking-admin-technician-gender-field">技師性別
                <select id="${ids.technicianGender}" required>
                  <option value="" disabled>請選擇性別</option>
                  <option value="male">男性技師</option>
                  <option value="female">女性技師</option>
                </select>
                <small>部分項目類型限制女性顧客只能預約女性技師，請依實際資料設定。</small>
              </label>
              <button type="button" class="button button-outline" data-technician-detail-save="profile" hidden>儲存基本資料</button>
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
              <p data-technician-service-prerequisite role="status" hidden></p>
              <div id="${ids.technicianServices}" class="booking-admin-technician-service-list"></div>
              <button type="button" class="button button-outline" data-technician-detail-save="services" hidden>儲存可服務項目</button>
            </fieldset>
            <fieldset id="bookingAdminInitialAvailability" class="booking-admin-technician-section hidden" hidden>
              <legend>上班時間與休假</legend>
              <div class="booking-admin-form-grid">
                <label>上班開始<input name="initialWorkStart" type="time"></label>
                <label>上班結束<input name="initialWorkEnd" type="time"></label>
              </div>
              <p>結束時間早於開始時間時，會跨到隔天。</p>
              <label>休假設定
                <select name="initialLeaveMode">
                  <option value="">請選擇</option>
                  <option value="none">沒有休假日</option>
                  <option value="dates">選擇休假日期</option>
                </select>
              </label>
              <div data-initial-leave-fields hidden>
                <p>直接點選日期。可跨月份選多天，再點一次可取消。</p>
                ${vacationCalendarMarkup()}
                <p data-initial-leave-selection aria-live="polite"></p>
                <button type="button" class="button button-outline" data-initial-leave-clear>清除選擇</button>
              </div>
            </fieldset>
            <section class="booking-admin-technician-section booking-admin-technician-publication" aria-label="公開狀態">
              <label class="booking-admin-toggle">
                <input id="${ids.technicianActive}" type="checkbox" checked>
                <span><strong>公開給會員預約</strong><small>關閉後會移到「已停用」；活動專屬技師不可直接停用，請先解除指定。</small></span>
              </label>
            </section>
          </form>
          <details id="bookingAdminTechnicianAvailability" class="booking-admin-technician-section hidden" hidden>
            <summary>上班時段與休假</summary>
            <div id="bookingAdminTechnicianAvailabilityBody"></div>
          </details>
          </div>
          <div class="booking-admin-technician-editor-footer">
            <div id="${ids.technicianModalMessage}" class="form-message hidden" role="status" aria-live="polite"></div>
            <div class="booking-admin-modal-actions booking-admin-technician-modal-actions">
              <button id="${ids.technicianModalCancel}" class="button button-outline" type="button">取消</button>
              <button id="${ids.technicianSave}" class="button button-dark" type="submit" form="${ids.technicianForm}">儲存修改</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(modal);
    }
    return true;
  }

  function bind() {
    document.getElementById(ids.settingsForm)?.addEventListener('submit', saveSettings);
    document.getElementById(ids.primaryTechnician)?.addEventListener('change', renderRequirementHint);
    document.getElementById(ids.technicianForm)?.addEventListener('submit', saveTechnician);
    for (const btn of document.querySelectorAll('[data-technician-detail-save]'))
      btn.addEventListener('click', () => { void saveTechnicianDetail(btn.dataset.technicianDetailSave, btn); });
    document.getElementById(ids.technicianServices)?.addEventListener('change', updateTechnicianServiceCount);
    bindInitialLeave();

    document.getElementById(ids.technicianForm)?.addEventListener('click', (event) => {
      const action = event.target?.closest?.('[data-technician-select]')?.dataset.technicianSelect;
      if (action !== 'all' && action !== 'none') return;
      for (const checkbox of document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]') || []) checkbox.checked = action === 'all';
      updateTechnicianServiceCount();
    });
    document.getElementById(ids.technicianNew)?.addEventListener('click', event => {
      if(normalDraftAllowed()) void state.normalDraftRoster?.openEditor(event.currentTarget);
      else openNewTechnicianModal(event.currentTarget);
    });
    document.getElementById('bookingAdminTechnicianApplicant')?.addEventListener('change', () => {
      document.getElementById('bookingAdminTechnicianConfirmReplacement').checked = false;
      renderLinkedTechnician();
    });
    document.getElementById(ids.technicianModalClose)?.addEventListener('click', () => closeTechnicianModal());
    document.getElementById(ids.technicianModalCancel)?.addEventListener('click', () => closeTechnicianModal());
    document.getElementById(ids.technicianActiveTab)?.addEventListener('click', () => setTechnicianTab('active'));
    document.getElementById(ids.technicianDisabledTab)?.addEventListener('click', () => setTechnicianTab('disabled'));
    document.getElementById(ids.technicianModal)?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget && window.matchMedia?.('(max-width: 768px)').matches) closeTechnicianModal();
    });
    document.addEventListener('keydown', (event) => {
      const modal = document.getElementById(ids.technicianModal);
      if (!modal || modal.classList.contains('hidden') || event.defaultPrevented) return;
      if (event.key === 'Escape') return closeTechnicianModal();
      if (event.key !== 'Tab') return;
      const controls = [...modal.querySelectorAll('button, input, select, textarea, summary, [tabindex]')]
        .filter(node => {
          const collapsed = node.closest('details:not([open])');
          const summary = collapsed?.querySelector(':scope > summary');
          if (collapsed && !summary?.contains(node)) return false;
          return (node.tabIndex >= 0 || (node === summary && !node.hasAttribute('tabindex')))
            && !node.matches(':disabled') && node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
        });
      const edge = event.shiftKey ? controls[0] : controls.at(-1);
      if (edge && (document.activeElement === edge || !modal.contains(document.activeElement))) {
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0]).focus();
      }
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

  function bindLeavePolicy(panel) {
    const form=panel.querySelector('[data-leave-form]'),fields=panel.querySelector('[data-leave-fields]');
    const status=panel.querySelector('[data-leave-status]'),retry=panel.querySelector('[data-leave-reload]');
    const windows=panel.querySelector('[data-leave-windows]'),quotas=panel.querySelector('[data-leave-quotas]');
    const summary=panel.querySelector('[data-leave-summary]'),effective=panel.querySelector('[data-leave-effective]');
    const overview=panel.querySelector('[data-leave-overview]');
    const saved=panel.querySelector('[data-leave-saved]');
    const legacy=panel.querySelector('[data-leave-legacy]');
    const noShift=panel.querySelector('[data-leave-no-shift]');
    const addQuota=panel.querySelector('[data-leave-add-quota]');
    const shiftKey=q=>q.startTime+'|'+q.endTime;
    const shiftText=q=>q.startTime+'–'+(q.endTime<=q.startTime?'隔日 ':'')+q.endTime;
    const discard=panel.querySelector('[data-leave-discard]'),keep=panel.querySelector('[data-leave-keep]');
    const confirmReload=panel.querySelector('[data-leave-confirm-reload]');
    function closeDiscard(restoreFocus=false){
      if(discard.hidden)return;
      discard.hidden=true;
      if(restoreFocus)retry.focus();
    }
    const monthError=panel.querySelector('#bookingLeaveMonthsError');
    const enabledText=enabled=>enabled?'已啟用':'未啟用';
    const updateDraft=()=>{
      for(const [kind,target] of [['window',windows],['quota',quotas]]){
        panel.querySelector(`[data-leave-empty="${kind}"]`).hidden=target.childElementCount>0;
        for(const [index,row] of [...target.children].entries()){
          const name=(kind==='window'?'開放時段':'人數限制')+` ${index+1}`;
          // A native select can clip the end of an overnight shift at narrow widths.
          const shift=kind==='quota'&&row.querySelector('select').selectedOptions[0]?.textContent;
          row.querySelector('legend').textContent=shift?name+' · '+shift:name;
          const remove=row.querySelector('button');
          remove.setAttribute('aria-label',`${remove.textContent}：${name}`);
        }
      }
      const used=new Set([...quotas.querySelectorAll('select')].map(item=>item.value));
      addQuota.disabled=!loaded?.shifts.some(q=>!used.has(shiftKey(q))) || quotas.childElementCount>=128;
      effective.textContent=form.elements.enabled.checked?'儲存後套用以下規則。':'停用後保留以下設定，但不限制技師自行排休。';
    };
    const dirty=()=>{
      hasDraft=true;
      closeDiscard();
      retry.textContent='放棄未儲存修改並重新載入';
      summary.textContent=`${enabledText(loaded?.enabled===true)} · 有未儲存修改`;
      updateDraft();
    };
    const originalParent=panel.parentElement,originalNext=panel.nextElementSibling;
    const roster=panel.closest('#technicianRosterRoot');
    const note=panel.querySelector('[data-leave-activation]');
    let loaded=null,busy=false,preconfiguring=false,legacyPlacement=false,hasDraft=false,rowId=0,accessRevision=0;
    const editable=()=>preconfiguring||rosterEditable();
    const scope=()=>({business:String(window.BusinessContext?.slug||state.config?.business||''),generation:window.BusinessContext?.generation,preconfiguring,accessRevision});
    function syncLeavePolicyLocation(){
      const parked=Boolean(window.NativeAdminWorkbench&&roster?.dataset.catalogOnly==='true'&&window.BusinessWorkspace?.allowsTechnicianSchedulePreparation?.());
      const next=parked||normalDraftAllowed();
      if(next!==preconfiguring||parked!==legacyPlacement){
        preconfiguring=next;legacyPlacement=parked;accessRevision++;panel.open=false;reset();
        if(parked)roster.insertBefore(panel,roster.firstChild);
        else if(panel.parentElement!==originalParent)originalParent.insertBefore(panel,originalNext);
      }
      note.hidden=!preconfiguring;
      const hide=!editable();
      if(hide!==panel.hidden){
        panel.hidden=hide;panel.classList.toggle('hidden',hide);accessRevision++;
        if(hide){panel.open=false;reset();}
      }
    }
    syncLeavePolicyLocation();
    window.addEventListener('member-admin:features-updated',syncLeavePolicyLocation);
    window.addEventListener('native-admin:access-ended',syncLeavePolicyLocation);
    const active=value=>{
      const current=scope();
      return panel.isConnected&&editable()&&value.business===current.business&&
        value.generation===current.generation&&value.preconfiguring===current.preconfiguring&&value.accessRevision===current.accessRevision;
    };
    const control=(parent,label,key,type,value,required)=>{
      const wrap=document.createElement('label'),input=document.createElement('input');
      wrap.textContent=label;input.type=type;input.dataset.key=key;input.value=value??'';input.required=required;
      if(type==='number'){input.min='0';input.max='999';input.step='1';input.inputMode='numeric';}
      wrap.append(input);parent.append(wrap);
    };
    function addRow(kind,value={}){
      const target=kind==='window'?windows:quotas;
      const limit=kind==='window'?32:128;
      if(target.childElementCount>=limit){status.textContent='此組最多 '+limit+' 筆。';return;}
      const row=document.createElement('fieldset');row.className='booking-admin-leave-row';
      const legend=document.createElement('legend');row.append(legend);
      const error=document.createElement('p');
      error.id=`bookingLeaveRowError${++rowId}`;error.className='booking-admin-leave-error';error.hidden=true;
      if(kind==='window'){
        control(row,'開放開始','opensAt','datetime-local',value.opensAt,true);
        control(row,'開放截止','closesAt','datetime-local',value.closesAt,true);
      }else{
        const label=document.createElement('label'),select=document.createElement('select');
        label.textContent='上班時段';
        select.dataset.key='shift';select.required=true;
        const used=new Set([...quotas.querySelectorAll('select')].map(field=>field.value));
        const selected=value.startTime?shiftKey(value):'';
        for(const shift of loaded.shifts)select.add(new Option(shiftText(shift),shiftKey(shift)));
        if(selected&&![...select.options].some(option=>option.value===selected))
          select.add(new Option(shiftText(value)+'（原班別）',selected));
        select.value=selected||[...select.options].find(option=>!used.has(option.value))?.value||'';
        label.append(select);row.append(label);
        control(row,'最多可休假人數','maxPeople','number',value.maxPeople,true);
      }
      const remove=document.createElement('button');
      remove.type='button';remove.className='button button-outline';
      remove.textContent=kind==='window'?'移除這個開放時段':'移除這個人數限制';
      remove.addEventListener('click',()=>{row.remove();dirty();panel.querySelector(kind==='window'?'[data-leave-add-window]':'[data-leave-add-quota]').focus();});
      row.append(error,remove);target.append(row);
      return row;
    }
    function reset(){
      loaded=null;hasDraft=false;closeDiscard();form.hidden=true;fields.disabled=true;
      overview.textContent='';overview.hidden=true;
      saved.textContent=legacy.textContent='';saved.hidden=legacy.hidden=noShift.hidden=true;
      windows.replaceChildren();quotas.replaceChildren();
      form.reset();setError(form.elements.maxMonths,monthError,'');summary.textContent='尚未載入';
      status.textContent='';retry.textContent='重新載入排休設定';
    }
    function paint(result,value){
      const p=result.policy;
      loaded={...value,version:result.version,canSave:result.canSave===true,enabled:p.enabled===true,
        supportsShiftQuotas:Array.isArray(result.shifts)||Array.isArray(p.shiftQuotas),
        shifts:Array.isArray(result.shifts)?result.shifts:[],legacy:p.quotas||[]};
      noShift.hidden=loaded.shifts.length>0;
      noShift.textContent=Array.isArray(result.shifts)?'目前沒有已設定的上班時段，請先儲存技師班表。':'暫時無法確認班別，請重新載入。';
      legacy.hidden=!loaded.legacy.length;
      legacy.textContent=legacy.hidden?'':'原有限制（保留） '+loaded.legacy.map(q=>
        (q.date||'每日')+' '+shiftText(q)+' 最多 '+q.maxPeople+' 人').join('；');
      hasDraft=false;closeDiscard();
      summary.textContent=enabledText(p.enabled===true);
      const windowCount=p.windows?.length||0,quotaCount=(p.shiftQuotas?.length||0)+loaded.legacy.length;
      const activeTimes=p.restrictWindows?(p.windows||[]).map(w=>w.opensAt.replace('T',' ')+' 至 '+w.closesAt.replace('T',' ')):[];
      saved.hidden=false;
      saved.textContent=['已儲存',summary.textContent,...activeTimes,
        ...(!p.restrictWindows?['不限制開放時段']:!activeTimes.length?['未開放自行排休']:[]),
        p.maxMonths==null?'不限制月份':'最遠到 '+p.maxMonths+' 個月後的月底',
        ...(p.shiftQuotas||[]).map(q=>shiftText(q)+' 最多 '+q.maxPeople+' 人')].join(' · ');
      overview.hidden=!loaded.enabled;
      overview.textContent=!loaded.enabled?'':[
        p.restrictWindows?(windowCount?`開放時段 ${windowCount} 組`:'未開放自行排休'):'不限制開放時段',
        p.maxMonths==null?'不限制月份':`最多 ${p.maxMonths} 個月`,
        quotaCount?`人數限制 ${quotaCount} 筆`:'不限制人數',
      ].join('・');
      form.elements.enabled.checked=p.enabled===true;
      form.elements.restrictWindows.checked=p.restrictWindows===true;
      form.elements.maxMonths.value=p.maxMonths??'';
      windows.replaceChildren();quotas.replaceChildren();
      for(const w of p.windows||[])addRow('window',w);
      for(const q of p.shiftQuotas||[])addRow('quota',q);
      setError(form.elements.maxMonths,monthError,'');updateDraft();
      retry.textContent='重新載入排休設定';form.hidden=false;
    }
    function setError(input,node,message){
      node.textContent=message;node.hidden=!message;
      if(message){input.setAttribute('aria-invalid','true');input.setAttribute('aria-errormessage',node.id);}
      else{input.removeAttribute('aria-invalid');input.removeAttribute('aria-errormessage');}
    }
    function validateRow(row){
      const input=key=>row.querySelector(`[data-key="${key}"]`);
      const firstEnd=input('closesAt'),isWindow=Boolean(firstEnd);
      const error=row.querySelector('.booking-admin-leave-error');
      for(const field of row.querySelectorAll('input,select'))setError(field,error,'');
      if(!isWindow){
        const select=input('shift');
        if(!select.value || [...quotas.querySelectorAll('select')].some(item=>item!==select&&item.value===select.value)){
          setError(select,error,select.value?'同一班別只能設定一次。':'請選擇上班時段。');return select;
        }
      }
      for(const field of row.querySelectorAll('input')){
        if(!field.validity.valid){
          const message=field.dataset.key==='maxPeople'?'請輸入 0–999 的整數。':'請填寫有效的日期與時間。';
          setError(field,error,message);return field;
        }
      }
      if(isWindow&&input('opensAt').value>=firstEnd.value){
        setError(firstEnd,error,'截止時間必須晚於開始時間。');return firstEnd;
      }
      return null;
    }
    function validateMonth(){
      const input=form.elements.maxMonths;
      setError(input,monthError,input.validity.valid?'':'請輸入 1–24 的整數，或留空。');
      return input.validity.valid?null:input;
    }
    async function perform(write=false,policy){
      if(busy||!editable())return;
      const value=scope();
      if(!value.business||!window.TechnicianPortalAdmin?.managerRequest){
        status.textContent='目前無法確認商家，請重新載入。';return;
      }
      if(write&&(!loaded||!active(loaded)||!loaded.canSave)){
        status.textContent='商家或授權已變更，請重新載入。';return;
      }
      busy=true;fields.disabled=true;retry.disabled=true;
      status.textContent=write?'正在儲存排休設定…':'正在讀取排休設定…';
      try{
        const request=window.TechnicianPortalAdmin.managerRequest(value.business);
        const data=await request('platform.technician.leave-policy.'+(write?'save':'get'),write?{policy,version:loaded.version}:{});
        if(!active(value)){reset();return;}
        if(!data?.policy||!Number.isInteger(data.version))throw Error('未能確認排休設定，請重新載入。');
        paint(data,value);
        status.textContent=write?(data.pendingActivation?'已預存排休設定，開通後才生效。':'已儲存排休設定。'):
          (loaded.canSave?'':'你可以查看這組設定，但沒有修改權限。');
      }catch(error){
        if(active(value)){
          status.textContent=error?.message||'無法取得或儲存排休設定。';
          if(['AUTH_REQUIRED','BUSINESS_FORBIDDEN','AUTH_INVALID','PERMISSION_DENIED'].includes(error?.code)){
            reset();status.textContent='商家或授權已變更，請重新載入。';
          }
        }else reset();
      }finally{busy=false;retry.disabled=false;fields.disabled=!loaded?.canSave;}
    }
    panel.addEventListener('toggle',()=>{
      if(loaded&&!active(loaded))reset();
      if(!panel.open)closeDiscard();
      else if(!loaded)void perform();
    });
    window.addEventListener('member-admin:features-updated',()=>{
      if(!editable()||(loaded&&!active(loaded)))reset();
    });
    retry.addEventListener('click',()=>{
      if(busy)return;
      if(!hasDraft){void perform();return;}
      discard.hidden=false;
      keep.focus();
    });
    keep.addEventListener('click',()=>closeDiscard(true));
    discard.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();closeDiscard(true);}
    });
    confirmReload.addEventListener('click',()=>{
      if(busy||discard.hidden||!hasDraft)return;
      closeDiscard(true);
      void perform();
    });
    for(const kind of ['window','quota'])panel.querySelector('[data-leave-add-'+kind+']').addEventListener('click',()=>{
      if(!loaded?.canSave||busy||!active(loaded))return;
      const row=addRow(kind);if(row){row.querySelector('input,select')?.focus();dirty();}
    });
    form.addEventListener('input',event=>{
      dirty();const field=event.target,row=field.closest('.booking-admin-leave-row');
      if(row?.querySelector('[aria-invalid]'))validateRow(row);
      else if(field===form.elements.maxMonths&&field.hasAttribute('aria-invalid'))validateMonth();
    });
    form.addEventListener('submit',event=>{
      event.preventDefault();
      if(busy||!loaded?.canSave)return;
      const invalid=[...[...windows.children].map(validateRow),validateMonth(),...[...quotas.children].map(validateRow)].find(Boolean);
      if(invalid){status.textContent='請先修正標示的欄位。';invalid.focus();return;}
      const rows=parent=>[...parent.children].map(row=>Object.fromEntries([...row.querySelectorAll('input')].map(input=>[input.dataset.key,input.value])));
      const maxMonths=form.elements.maxMonths.value;
      const policy={enabled:form.elements.enabled.checked,restrictWindows:form.elements.restrictWindows.checked,
        maxMonths:maxMonths===''?null:Number(maxMonths),windows:rows(windows),quotas:loaded.legacy};
      // Older servers accept only the existing date-policy keys.
      if(loaded.supportsShiftQuotas)policy.shiftQuotas=[...quotas.children].map(row=>{
        const [startTime,endTime]=row.querySelector('select').value.split('|');
        return {startTime,endTime,maxPeople:row.querySelector('input').valueAsNumber};
      });
      void perform(true,policy);
    });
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
    if (window.NativeAdminWorkbench) return window.NativeAdminWorkbench.request(action,payload);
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
    if (!bookingGranted()) {
      state.data=null;
      if(state.normalDraftRoster?.allowed())await state.normalDraftRoster.reload(showFeedback);
      return;
    }
    if(state.normalDraftRoster?.enabled()) { if(state.normalDraftRoster.allowed()) await state.normalDraftRoster.reload(showFeedback); return; }
    if (state.loading) return;
    if (state.technicianOrder?.saving) { state.technicianOrder.refreshAfterSave=true; return; }
    const orderScope=technicianOrderScope();
    state.loading = true;
    const catalogRevision = state.serviceCatalogRevision;
    const scopeGeneration = window.BusinessContext?.generation;
    const technicianOperations = technicianOperationsAvailable();
    const technicianAccessRevision = state.technicianAccessRevision;
    const button = document.getElementById('bookingAdminResourceRefreshButton');
    if (button) { button.disabled = true; button.textContent = '更新中…'; }
    try {
      const data = await request('admin.booking.resources.bootstrap');
      if (scopeGeneration !== window.BusinessContext?.generation) return;
      if (!bookingGranted()) { state.data = null; return; }
      state.data = {
        orderScope,settings: data.settings || {},
        technicians: technicianOperations && technicianAccessRevision === state.technicianAccessRevision && technicianOperationsAvailable() && Array.isArray(data.technicians) ? data.technicians : [],
      };
      // A pre-save resource response can arrive after the newer catalog event.
      if (catalogRevision === state.serviceCatalogRevision && Array.isArray(data.services)) {
        updateTechnicianServiceCatalog(data.services);
      }
      renderResourceFields(state.data.settings);
      renderPrimaryOptions();
      renderTechnicians();
      if (showFeedback) showMessage('預約人數、活動專屬技師與技師清單已更新。', 'success');
    } catch (error) {
      showMessage(error?.message || '無法更新預約人數與技師設定。', 'error');
    } finally {
      state.loading = false;
      if (button) { button.disabled = state.savingSettings; button.textContent = '更新設定'; }
      if(state.refreshAfterProvision||(technicianOperationsAvailable()&&
          (!technicianOperations||technicianAccessRevision!==state.technicianAccessRevision))){
        state.refreshAfterProvision=false;
        if(bookingGranted()&&scopeGeneration===window.BusinessContext?.generation)void refresh(false);
      }
    }
  }

  function technicianOrderScope() {
    return JSON.stringify([window.BusinessContext?.slug || state.config?.business,
      window.BusinessContext?.generation,state.technicianAccessRevision,Boolean(window.NativeAdminWorkbench)]);
  }

  function renderResourceFields(settings) {
    document.getElementById(ids.maxPartySize).value = String(Number(settings.maxPartySize) || 1);
    const onsite=document.getElementById(ids.allowMemberOnsiteFemale);
    onsite.checked=settings.allowMemberOnsiteFemale!==false;
    onsite.disabled=typeof settings.allowMemberOnsiteFemale!=='boolean';
    const generalOnsite=document.getElementById(ids.allowMemberOnsiteGeneral);
    generalOnsite.checked=settings.allowMemberOnsiteGeneral===true;
    generalOnsite.disabled=typeof settings.allowMemberOnsiteGeneral!=='boolean';
  }

  function configuredExclusiveIds(settings) {
    if(Array.isArray(settings?.primaryTechnicianIds))return [...new Set(settings.primaryTechnicianIds.filter(id=>typeof id==='string'&&id))];
    return settings?.primaryTechnicianId?[String(settings.primaryTechnicianId)]:[];
  }
  function renderPrimaryOptions(data=state.data,parked=false) {
    const select = document.getElementById(ids.primaryTechnician);
    if (!select) return;
    const current = String(data?.settings?.primaryTechnicianId || '');
    const technicians=Array.isArray(data?.technicians)?data.technicians:[];
    const active = technicians.filter(item=>item.isActive&&(!parked||item.pendingActivation!==true)).slice().sort(sortTechnicians);
    const group=document.getElementById('bookingAdminActivityExclusiveTechnicians');
    const legacyField=document.getElementById('bookingAdminLegacyPrimaryField');
    const modern=Boolean(group)&&Array.isArray(data?.settings?.primaryTechnicianIds);
    if(legacyField)legacyField.hidden=modern;
    if(group)group.hidden=!modern;
    const intro=document.getElementById('bookingAdminPrimaryPolicyIntro');
    if(intro)intro.textContent=modern?'勾選活動專屬技師，可選一位或多位。':'活動專屬技師是否必選，由下方選單決定。';
    if(modern){
      state.primarySelection=configuredExclusiveIds(data.settings);
      const choices=group.querySelector('[data-activity-exclusive-choices]');
      choices.replaceChildren();
      const rows=[...active,...state.primarySelection.filter(id=>!active.some(item=>item.technicianId===id)).map(id=>({...technicians.find(item=>item.technicianId===id),technicianId:id,originalOnly:true}))];
      for(const item of rows){
        const label=document.createElement('label'),check=document.createElement('input'),name=document.createElement('span');
        check.type='checkbox';check.value=item.technicianId;check.checked=state.primarySelection.includes(item.technicianId);
        name.textContent=(item.name||'原設定技師')+(item.originalOnly?'（原設定，未公開）':'');
        label.append(check,name);choices.append(label);
        check.addEventListener('change',()=>{
          state.primarySelection=state.primarySelection.filter(id=>id!==item.technicianId);
          if(check.checked)state.primarySelection.push(item.technicianId);
          renderRequirementHint();
        });
      }
      if(!rows.length){const text=document.createElement('p');text.textContent='目前沒有可指定的技師。';choices.append(text);}
      const note=document.getElementById('bookingAdminPrimaryRewardHint');
      if(note)note.textContent='回饋計算：符合活動專屬技師條件的服務，才列入相關回饋。';
      select.disabled=true;
      renderRequirementHint();
      return;
    }
    state.primarySelection=null;
    select.replaceChildren();
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = '不指定活動專屬技師';
    select.appendChild(empty);
    active.forEach((technician) => {
      const option = document.createElement('option');
      option.value = technician.technicianId;
      option.textContent = technician.name;
      select.appendChild(option);
    });
    if(parked&&current&&!active.some(item=>item.technicianId===current)){
      // Preserve an existing primary even when its overlaid draft is not a
      // live choice. Never offer a different draft-only technician as primary.
      const row=technicians.find(item=>item.technicianId===current);
      select.appendChild(new Option((row?.name||'原活動專屬技師')+'（原設定）',current));
    }
    select.value = ((parked&&current)||active.some(item=>item.technicianId===current))?current:'';
    select.disabled = select.options.length<=1;
    renderRequirementHint();
  }

  function renderRequirementHint() {
    const modern=Array.isArray(state.primarySelection);
    const required=modern?state.primarySelection.length>0:Boolean(document.getElementById(ids.primaryTechnician)?.value);
    const hint = document.getElementById(modern?'bookingAdminActivityExclusiveHint':'bookingAdminPrimaryRequirementHint');
    if(modern){if(hint)hint.textContent=required?'已選 '+state.primarySelection.length+' 位；第一位預約人須選其中一位，會員360可個別免強制。':'未指定活動專屬技師，會員可依預約規則選擇技師。';return;}
    if (hint) hint.textContent = required
      ? '每筆新預約至少一位須選活動專屬技師，其他人才能依店家設定選現場安排。'
      : '不必預約活動專屬技師，可選其他開放技師或現場安排。';
  }

  async function saveSettings(event) {
    event.preventDefault();
    const draft=state.normalDraftRoster?.rulesReady()?state.normalDraftRoster:null;
    if ((!rosterEditable()&&!draft) || state.savingSettings) return;
    const value = Number(document.getElementById(ids.maxPartySize)?.value);
    const modern=Array.isArray(state.primarySelection);
    const selection=modern?[...state.primarySelection]:null;
    const primaryTechnicianId = modern?(selection[0]||''):String(document.getElementById(ids.primaryTechnician)?.value || '');
    const requirePrimaryTechnician = Boolean(primaryTechnicianId);
    if(draft&&(selection||[primaryTechnicianId]).some(id=>id&&!configuredExclusiveIds(draft.settings).includes(id)&&!draft.rows.some(row=>row.technicianId===id&&row.isActive&&row.pendingActivation!==true)))
      return showMessage(modern?'尚未開通的預存技師不能成為活動專屬技師。':'尚未開通的預存技師不能成為目前活動專屬技師。','error');
    const draftAccess=draft?.revision();
    const currentDraft=()=>!draft||(draft.allowed()&&draft.revision()===draftAccess);
    const onsite=document.getElementById(ids.allowMemberOnsiteFemale);
    const allowMemberOnsiteFemale=onsite.disabled?undefined:onsite.checked;
    const generalOnsite=document.getElementById(ids.allowMemberOnsiteGeneral);
    const allowMemberOnsiteGeneral=generalOnsite.disabled?undefined:generalOnsite.checked;
    if (!Number.isInteger(value) || value < 1 || value > 10) return showMessage('預約人數上限必須是 1–10 的整數。', 'error');

    const button = document.getElementById(ids.settingsSave);
    const refreshButton = document.getElementById('bookingAdminResourceRefreshButton');
    if (refreshButton) refreshButton.disabled = true;
    state.savingSettings = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '儲存中…');
    try {
      const payload={maxPartySize:value,primaryTechnicianId,requirePrimaryTechnician,...(modern?{primaryTechnicianIds:selection}:{}),
        ...(allowMemberOnsiteFemale===undefined?{}:{allowMemberOnsiteFemale}),
        ...(allowMemberOnsiteGeneral===undefined?{}:{allowMemberOnsiteGeneral}),
        expectedUpdatedAt:(draft?.settings||state.data?.settings)?.updatedAt||undefined};
      const result=draft?await window.NativeAdminWorkbench.request('admin.booking.resources.settings.save',payload)
        :await request('admin.booking.resources.settings.save',payload,true);
      if(!currentDraft())return;
      if(draft){
        if(!result?.settings?.updatedAt)throw clientError('API_RESPONSE_ERROR','無法確認預約設定，請重新載入。');
        draft.settings={...draft.settings,...result.settings};
        renderResourceFields(draft.settings);renderPrimaryOptions({settings:draft.settings,technicians:draft.rows},true);renderTechnicians();
        showMessage(bookingGranted()?'預約設定已儲存。':'預約設定已儲存，開通後才生效。','success');
        return;
      }
      state.data = state.data || { settings: {}, technicians: [] };
      state.data.settings = result.settings || { ...state.data.settings, maxPartySize: value, primaryTechnicianId, requirePrimaryTechnician,...(modern?{primaryTechnicianIds:selection}:{}) };
      renderPrimaryOptions();
      renderTechnicians();
      const primary = (state.data.technicians || []).find((item) => item.technicianId === state.data.settings.primaryTechnicianId);
      showMessage(modern?(selection.length?`預約設定已儲存，已指定 ${selection.length} 位活動專屬技師。`:'預約設定已儲存，未指定活動專屬技師。'):(primary ? `預約設定已儲存；活動專屬技師為 ${primary.name}，每筆新預約至少一位須選活動專屬技師。` : '預約設定已儲存；不必預約活動專屬技師也能成立預約，請選擇可服務的技師。'), 'success');
    } catch (error) {
      if(!currentDraft())return;
      showMessage(error?.code === 'CONFLICT' ? '預約設定已被其他管理者更新，已重新載入最新資料。' : error?.message || '預約設定儲存失敗。', 'error');
      if (error?.code === 'CONFLICT'||error?.code==='PLATFORM_CONFLICT') { if(draft)await draft.reload(true);else await refresh(false); }
    } finally {
      state.savingSettings = false;
      finishPending?.();
      if (refreshButton) refreshButton.disabled = state.loading;
      setButtonBusy(button, false, '儲存預約設定');
    }
  }

  const maxVacationDates=62;
  const vacationHorizonDays=730;
  const isoDate=date=>date.toISOString().slice(0,10);
  const civilDay=day=>new Date(day+'T00:00:00Z');
  const shift=(day,amount)=>isoDate(new Date(civilDay(day).getTime()+amount*86_400_000));
  const todayTaipei=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const vacationMonthTitle=new Intl.DateTimeFormat('zh-TW',{timeZone:'UTC',year:'numeric',month:'long'});
  const nextVacationMonth=(month,step)=>{const date=civilDay(month);date.setUTCMonth(date.getUTCMonth()+step);return isoDate(date);};
  const firstOfMonth=day=>day.slice(0,7)+'-01';

  function vacationCalendarMarkup() {
    return `<div class="booking-admin-technician-vacation-toolbar">
      <button class="button button-outline" type="button" data-prev aria-label="上一個月">‹</button>
      <strong data-month aria-live="polite"></strong>
      <button class="button button-outline" type="button" data-next aria-label="下一個月">›</button>
    </div>
    <div class="booking-admin-technician-vacation-grid booking-admin-technician-vacation-week" aria-hidden="true"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
    <div class="booking-admin-technician-vacation-grid" data-calendar role="group" aria-label="技師休假月曆"></div>`;
  }

  function drawVacationCells(calendar,month,{today,last,changes,saved=()=>false}) {
    const focused=calendar.contains(document.activeElement)?document.activeElement.dataset.vacationDate:'';
    const cells=Array.from({length:civilDay(month).getUTCDay()},()=>{
      const blank=document.createElement('span');blank.setAttribute('aria-hidden','true');return blank;
    });
    const limit=nextVacationMonth(month,1);
    for(let day=month;day<limit;day=shift(day,1)){
      const button=document.createElement('button'),onLeave=saved(day),change=changes.get(day);
      button.type='button';
      button.dataset.vacationDate=day;button.dataset.saved=String(onLeave);
      if(change!==undefined)button.dataset.change=change?'add':'remove';
      button.dataset.unavailable=String(day<today||(!onLeave&&day>last));
      button.disabled=button.dataset.unavailable==='true';
      button.setAttribute('aria-label',day+(change===true?'（待新增休假）':change===false?'（待取消休假）':onLeave?'（已儲存休假）':''));
      button.setAttribute('aria-pressed',String(change??onLeave));
      if(day===today)button.setAttribute('aria-current','date');
      button.textContent=String(Number(day.slice(8)));cells.push(button);
    }
    calendar.replaceChildren(...cells);
    return focused ? calendar.querySelector('[data-vacation-date="'+focused+'"]') : null;
  }

  const initialVacationDraft={month:'',dates:new Map()};
  const initialSection=()=>document.getElementById('bookingAdminInitialAvailability');
  function initialVacationDates(today=todayTaipei(),last=shift(today,vacationHorizonDays)) {
    for(const day of initialVacationDraft.dates.keys())if(day<today||day>last)initialVacationDraft.dates.delete(day);
    return [...initialVacationDraft.dates.keys()].sort();
  }
  function syncInitialLeave() {
    const box=initialSection(),fields=box.querySelector('[data-initial-leave-fields]');
    const mode=box.querySelector('[name="initialLeaveMode"]').value;
    fields.hidden=box.hidden||mode==='none';
    fields.classList.toggle('hidden',fields.hidden);
    if(fields.hidden)return;
    const today=todayTaipei(),last=shift(today,vacationHorizonDays);
    initialVacationDraft.month=initialVacationDraft.month||firstOfMonth(today);
    if(initialVacationDraft.month<firstOfMonth(today))initialVacationDraft.month=firstOfMonth(today);
    const month=initialVacationDraft.month,days=initialVacationDates(today,last);
    fields.querySelector('[data-month]').textContent=vacationMonthTitle.format(civilDay(month));
    fields.querySelector('[data-prev]').disabled=month<=firstOfMonth(today);
    fields.querySelector('[data-next]').disabled=month>=firstOfMonth(last);
    fields.querySelector('[data-initial-leave-clear]').disabled=!days.length;
    fields.querySelector('[data-initial-leave-selection]').textContent=days.length
      ? '已選 '+days.length+' 天休假（含其他月份）' : '尚未選擇休假日期；若不休假，請選「沒有休假日」。';
    drawVacationCells(fields.querySelector('[data-calendar]'),month,{today,last,changes:initialVacationDraft.dates})
      ?.focus({preventScroll:true});
  }
  function bindInitialLeave() {
    const box=initialSection(),fields=box.querySelector('[data-initial-leave-fields]');
    const mode=box.querySelector('[name="initialLeaveMode"]');
    mode.addEventListener('change',syncInitialLeave);
    for(const [control,step] of [['[data-prev]',-1],['[data-next]',1]]) {
      const button=fields.querySelector(control);
      button.addEventListener('click',()=>{
        if(box.hidden||fields.hidden||button.disabled)return;
        initialVacationDraft.month=nextVacationMonth(initialVacationDraft.month,step);
        syncInitialLeave();
        if(button.disabled)fields.querySelector('[data-calendar] button:enabled')?.focus({preventScroll:true});
      });
    }
    fields.querySelector('[data-calendar]').addEventListener('click',event=>{
      const button=event.target.closest('button[data-vacation-date]');
      if(box.hidden||fields.hidden||!button||button.disabled)return;
      const today=todayTaipei(),last=shift(today,vacationHorizonDays),day=button.dataset.vacationDate;
      const dates=initialVacationDates(today,last);
      if(day<today||day>last){syncInitialLeave();return;}
      if(initialVacationDraft.dates.has(day))initialVacationDraft.dates.delete(day);
      else if(dates.length<maxVacationDates) initialVacationDraft.dates.set(day,true);
      else {showTechnicianModalMessage('一次最多選擇 '+maxVacationDates+' 個休假日。','error');return;}
      mode.value='dates';
      showTechnicianModalMessage('','');
      syncInitialLeave();
    });
    fields.querySelector('[data-initial-leave-clear]').addEventListener('click',()=>{
      initialVacationDraft.dates.clear();
      syncInitialLeave();
      fields.querySelector('[data-calendar] button:enabled')?.focus({preventScroll:true});
    });
  }

  function initialAvailability(draftVisible) {
    const section=initialSection();
    section.hidden=!draftVisible;
    section.classList.toggle('hidden',section.hidden);
    initialVacationDraft.month='';
    initialVacationDraft.dates.clear();
    syncInitialLeave();
  }

  async function saveTechnician(event) {
    event.preventDefault();
    if (state.savingTechnician || state.lifecycleBusy) return;
    const editor = state.technicianEditor;
    // Enter in a profile input must not submit the separate roster section.
    if (editor && !editor.combined && editor.profile
        && event.currentTarget.contains(document.activeElement)
        && document.activeElement.closest('.booking-admin-technician-identity-fields,.booking-admin-technician-gender-field')) {
      const button=event.currentTarget.querySelector('[data-technician-detail-save="profile"]');
      await saveTechnicianDetail('profile',button.hidden ? document.getElementById(ids.technicianSave) : button);
      return;
    }
    if (editor && !editor.combined && !editor.roster) {
      if (editor.profile !== editor.services) await saveTechnicianDetail(editor.profile ? 'profile' : 'services', document.getElementById(ids.technicianSave));
      return;
    }
    if (!(state.draftRosterContext?.allowed() || rosterEditable()) || (editor && !technicianEditorCurrent(editor))) return;
    const mode = event.currentTarget.dataset.technicianEditorMode;
    const rosterOnly = mode === 'roster';
    if (mode === 'edit' && !canUseCombinedTechnicianEditor()) return closeTechnicianModal(true);
    const name = String(document.getElementById(ids.technicianName)?.value || '').trim();
    const genderField = document.getElementById(ids.technicianGender);
    const gender = genderField?.value;
    const allowedServiceIds = [...(document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]:checked') || [])].map((node) => node.value);
    if (!rosterOnly && !name) return showTechnicianModalMessage('請輸入技師名稱。', 'error');
    if (!rosterOnly && !['male','female'].includes(gender)) {
      showTechnicianModalMessage('請選擇技師性別。', 'error');
      genderField?.focus();
      return;
    }
    if (!rosterOnly && Boolean(document.getElementById(ids.technicianActive)?.checked) && !allowedServiceIds.length) return showTechnicianModalMessage('公開技師前，請至少勾選一項可預約服務。', 'error');

    const technicianId = document.getElementById(ids.technicianId)?.value || undefined;
    const expectedUpdatedAt = document.getElementById(ids.technicianExpectedUpdatedAt)?.value || undefined;
    const draftRoster=state.draftRosterContext;
    const selected = draftRoster ? '' : document.getElementById('bookingAdminTechnicianApplicant')?.value;
    const session = lifecycleManager();
    if (selected) {
      if (!technicianId || !expectedUpdatedAt || !session?.request || session.business !== state.applicantsScope ||
          !state.applicants.some(a => a.id === selected && a.assignable === true && !a.technicianId)) {
        return showTechnicianModalMessage('這個 LINE 帳號已無法分配，請重新載入技師資料。', 'error');
      }
      if (state.applicants.some(a => a.technicianId === technicianId) &&
          !document.getElementById('bookingAdminTechnicianConfirmReplacement').checked)
        return showTechnicianModalMessage('請先確認更換 LINE 帳號會移除原上班時間與休假。', 'error');
    }
    const initial = document.getElementById('bookingAdminInitialAvailability');
    if (state.profileSetupPending) {
      const panel = document.getElementById('bookingAdminTechnicianAvailability');
      showTechnicianModalMessage('請先載入這位技師的上班時間與休假。', 'error');
      if (panel && !panel.hidden) {
        panel.open = true;
        panel.querySelector('summary')?.focus();
      }
      return;
    }
    let availability;
    if (!selected && state.stagedAvailability) {
      const staged=state.stagedAvailability();
      if (staged.error) {
        showTechnicianModalMessage(staged.error,'error');
        staged.field?.focus();
        return;
      }
      availability=staged.input;
    } else if (selected && state.stagedAvailability?.({validate:false}).changed) {
      return showTechnicianModalMessage('更換 LINE 帳號會清除舊班表與休假。請先儲存班表變更，或放棄這次變更再更換。','error');
    }
    if (!initial.hidden) {
      const start = initial.querySelector('[name="initialWorkStart"]');
      const end = initial.querySelector('[name="initialWorkEnd"]');
      const leave = initial.querySelector('[name="initialLeaveMode"]');
      const vacationDates=initialVacationDates();
      const invalid = !start.value ? [start, '請設定上班時間：選擇開始時間。']
        : !end.value || start.value === end.value ? [end, '請設定上班時間：選擇與開始不同的結束時間。']
        : !leave.value ? [leave, '請設定休假日，或選擇「沒有休假日」。']
        : leave.value === 'dates' && !vacationDates.length ? [initial.querySelector('[data-calendar] button:enabled')||leave, '請在月曆選擇休假日期，或選擇「沒有休假日」。']
        : null;
      if (invalid) {
        showTechnicianModalMessage(invalid[1], 'error');
        invalid[0].focus();
        return;
      }
      availability = { workStartTime: start.value, workEndTime: end.value, vacationDates: leave.value === 'dates' ? vacationDates : [] };
    }
    if (rosterOnly && !availability && !selected) {
      if (editor?.profile || editor?.services) return showTechnicianModalMessage('班表與 LINE 設定沒有變更。', 'success');
      return closeTechnicianModal();
    }
    const business = String(window.BusinessContext?.slug || state.config?.business || '');
    const scopeGeneration = window.BusinessContext?.generation;
    const draftAccess=draftRoster?.revision?.();
    const stillCurrent = () => (draftRoster?state.draftRosterContext===draftRoster&&draftRoster.allowed()&&draftAccess===draftRoster.revision?.():rosterEditable()) &&
      (!editor || technicianEditorCurrent(editor)) && (mode !== 'edit' || canUseCombinedTechnicianEditor(draftRoster)) &&
      scopeGeneration === window.BusinessContext?.generation &&
      business === String(window.BusinessContext?.slug || state.config?.business || '');
    const button = document.getElementById(ids.technicianSave);
    state.savingTechnician = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '儲存中…');
    const editingField=document.activeElement;
    if(document.getElementById(ids.technicianForm)?.contains(editingField)&&
      editingField.matches('input:not([type="checkbox"]),textarea'))editingField.blur();
    try {
      const existing=editor?.technician || draftRoster?.rows?.find(row=>row.technicianId===technicianId);
      // Live and parked merchants append in SQL. Only the legacy standalone surface lacks the tenant RPC.
      const order=technicianId ? {sortOrder:Number(existing?.sortOrder)||0}
        : merchantBooking() || draftRoster ? {} : {sortOrder:Math.max(-1,...(state.data?.technicians||[]).map(row=>Number(row.sortOrder)||0))+1};
      const fields = rosterOnly ? {rosterOnly:true} : { name, ...order, gender, allowedServiceIds, isActive: Boolean(document.getElementById(ids.technicianActive)?.checked) };
      const payload = { technicianId, expectedUpdatedAt, ...fields, ...(availability ? { availability } : {}) };
      let result;
      if (draftRoster) {
        const signature=JSON.stringify(['draft',business,payload]);
        if(state.assignmentAttempt?.signature!==signature)state.assignmentAttempt={signature,requestId:crypto.randomUUID()};
        result = await window.NativeAdminWorkbench.request('admin.booking.resources.technician.save',{...payload,requestId:state.assignmentAttempt.requestId});
      } else if (selected) {
        payload.applicantId = selected;
        const signature = JSON.stringify([business, payload]);
        if (state.assignmentAttempt?.signature !== signature)
          state.assignmentAttempt = { signature, requestId: crypto.randomUUID() };
        result = await session.request('platform.technician.roster.update', { ...payload, requestId: state.assignmentAttempt.requestId });
      } else {
        if (merchantBooking()) {
          const signature = JSON.stringify([business, payload]);
          if (state.assignmentAttempt?.signature !== signature)
            state.assignmentAttempt = { signature, requestId: crypto.randomUUID() };
          payload.requestId = state.assignmentAttempt.requestId;
        }
        result = await request('admin.booking.resources.technician.save', payload, true);
      }
      if (!stillCurrent()) return;
      const saved = result.technician;
      if (!saved?.technicianId) throw clientError('API_RESPONSE_ERROR', '無法確認技師儲存結果。');
      if (draftRoster) {
        if(saved.pendingActivation!==true)throw clientError('API_RESPONSE_ERROR','無法確認預存技師設定。');
        state.assignmentAttempt=null;
        closeTechnicianModal(true);
        draftRoster.saved(saved);
        return;
      }
      if (selected || merchantBooking()) state.assignmentAttempt = null;
      if (selected) {
        state.applicants = state.applicants.map(a => a.id === selected ? { ...a, technicianId, assignable: false }
          : a.technicianId === technicianId ? { ...a, technicianId: null } : a);
        window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
        window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-opened'));
      } else if (availability) {
        window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-opened'));
        window.dispatchEvent(new CustomEvent('member-admin:technician-calendar-opened'));
      }
      state.data = state.data || { settings: {}, technicians: [] };
      const rows = Array.isArray(state.data.technicians) ? state.data.technicians : [];
      const index = rows.findIndex((item) => item.technicianId === saved.technicianId);
      // Only a legacy order at the old upper bound can require key compaction.
      const compacted=!technicianId && rows.some(row=>Number(row.sortOrder)>=9999);
      if (index >= 0) rows[index] = saved; else rows.push(saved);
      rows.sort(sortTechnicians);
      state.data.technicians = rows;
      const activeElement = document.activeElement;
      const restoreFocus = activeElement === document.body || document.getElementById(ids.technicianModal)?.contains(activeElement);
      const opener = state.technicianOpener;
      renderPrimaryOptions();
      const updatedEditButton = renderTechnicians(technicianId ? saved.technicianId : null);
      if (rosterOnly && (editor?.profile || editor?.services)) {
        editor.technician = saved;
        state.technicianOpener = updatedEditButton;
        document.getElementById(ids.technicianExpectedUpdatedAt).value = saved.updatedAt;
        renderLinkedTechnician();
        configureAvailability(saved.technicianId);
        showTechnicianModalMessage(selected ? 'LINE 分配已儲存。' : '班表與休假已儲存。', 'success');
        return;
      }
      closeTechnicianModal(true);
      if (restoreFocus) {
        const target = [updatedEditButton, opener, document.getElementById(ids.technicianNew)]
          .find((element) => element?.isConnected && element.getClientRects().length);
        target?.focus({preventScroll:true});
      }
      if(compacted)void refresh(false);
      showMessage(selected ? '技師設定與 LINE 分配已儲存。' : '技師設定已儲存。', 'success');
    } catch (error) {
      if (!stillCurrent()) return;
      showTechnicianModalMessage(['CONFLICT','PLATFORM_CONFLICT'].includes(error?.code) ? '技師資料已被其他管理者更新，請重新開啟技師資料。' : error?.message || '技師設定儲存失敗。', 'error');
      if (selected && ['PLATFORM_CONFLICT','TECHNICIAN_ALREADY_LINKED','TECHNICIAN_NOT_FOUND','TECHNICIAN_UNAVAILABLE'].includes(error?.code))
        window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
      if (['CONFLICT','PLATFORM_CONFLICT'].includes(error?.code)) {
        if(draftRoster)await draftRoster.reload(true);else await refresh(false);
      }
    } finally {
      state.savingTechnician = false;
      finishPending?.();
      setButtonBusy(button,false,draftRoster?'預存技師設定':editor && !editor.combined && (editor.profile || editor.services) ? '儲存班表與 LINE' : '儲存修改');
    }
  }

  function rosterLineBindingSignature(business) {
    return business === state.applicantsScope
      ? JSON.stringify(state.applicants.filter(a => a.technicianId).map(a => [a.technicianId, a.id, a.entranceSuspended === true]).sort())
      : '';
  }

  function detailEditable(kind) {
    return technicianOperationsAvailable() && !window.NativeAdminWorkbench
      && window.BusinessWorkspace?.canEditTechnicianDetails?.(kind) === true;
  }

  function technicianEditorAccess() {
    const roster=rosterEditable();
    const combined=roster && canUseCombinedTechnicianEditor(null);
    const profile=combined || detailEditable('profile');
    const services=combined || detailEditable('services');
    const parameters=technicianOperationsAvailable() && window.BusinessWorkspace?.canEditTechnicianParameters?.()===true;
    return {roster, combined, profile, services, parameters, key: JSON.stringify([roster,combined,profile,services,parameters])};
  }

  function technicianEditorCurrent(editor) {
    return state.technicianEditor===editor && editor.key===technicianEditorAccess().key
      && editor.generation===window.BusinessContext?.generation && editor.slug===window.BusinessContext?.slug;
  }

  function technicianServiceIds() {
    return [...document.getElementById(ids.technicianServices).querySelectorAll('input[type="checkbox"]:checked')].map(node=>node.value);
  }

  function syncDetailServiceAccess(editor) {
    if (!editor.services || editor.combined) return;
    const form=document.getElementById(ids.technicianForm);
    const valid=['male','female'].includes(editor.technician.gender);
    const note=form.querySelector('[data-technician-service-prerequisite]');
    note.hidden=valid;
    note.textContent=valid ? '' : editor.profile
      ? '這位技師尚未設定性別。請先在上方「基本資料」補填並儲存性別，再調整可服務項目。'
      : '這位技師尚未設定性別。請有技師基本資料編輯權限的管理員先補填性別，再調整可服務項目。';
    form.querySelector('.booking-admin-technician-service-toolbar').hidden=!valid;
    document.getElementById(ids.technicianServices).hidden=!valid;
    if (!valid) document.getElementById(ids.technicianServices).replaceChildren();
    if (editor.roster || editor.profile) form.querySelector('[data-technician-detail-save="services"]').hidden=!valid;
    else document.getElementById(ids.technicianSave).hidden=!valid;
  }

  async function saveTechnicianDetail(kind, button) {
    const editor=state.technicianEditor;
    if (!editor || editor.combined || !editor[kind] || !technicianEditorCurrent(editor)
      || state.savingTechnician || state.lifecycleBusy || button.hidden) return;
    const technician=editor.technician;
    if (!technician.technicianId || !technician.updatedAt) return;
    const single = !editor.roster && editor.profile!==editor.services;
    let fields;
    if (kind==='profile') {
      const name=document.getElementById(ids.technicianName);
      const gender=document.getElementById(ids.technicianGender);
      if (!name.value.trim() || !name.checkValidity()) {
        name.focus(); return showTechnicianModalMessage('請輸入有效的技師名稱。','error');
      }
      if (!['male','female'].includes(gender.value)) {
        gender.focus(); return showTechnicianModalMessage('請選擇技師性別。','error');
      }
      fields={name:name.value.trim(),sortOrder:Number(technician.sortOrder)||0,gender:gender.value};
    } else {
      if (!['male','female'].includes(technician.gender)) return;
      const serviceIds=technicianServiceIds();
      const baseline=new Set(editor.serviceIds);
      if (serviceIds.length===baseline.size && serviceIds.every(id=>baseline.has(id))) {
        if (single) closeTechnicianModal();
        return;
      }
      if (technician.isActive && !serviceIds.length) {
        return showTechnicianModalMessage('請至少選擇一項可預約服務。','error');
      }
      fields={serviceIds};
    }
    const signature=JSON.stringify([kind,technician.updatedAt,fields]);
    if (editor.attempt?.signature!==signature) editor.attempt={signature,requestId:crypto.randomUUID()};
    const buttonText=button.textContent;
    state.savingTechnician=true;
    const finishPending=window.AdminBookingUX?.begin?.();
    setButtonBusy(button,true,'儲存中…');
    try {
      const {technician:saved}=await request(`admin.booking.resources.technician.${kind}.update`, {
        technicianId:technician.technicianId, expectedUpdatedAt:technician.updatedAt, requestId:editor.attempt.requestId, ...fields,
      }, true);
      if (!technicianEditorCurrent(editor)) return;
      if (saved?.technicianId!==technician.technicianId || !saved.updatedAt)
        throw clientError('API_RESPONSE_ERROR','無法確認技師儲存結果。');
      editor.technician=saved;
      editor.attempt=null;
      document.getElementById(ids.technicianExpectedUpdatedAt).value=saved.updatedAt;
      state.data.technicians=state.data.technicians.map(item=>item.technicianId===saved.technicianId?saved:item);
      renderPrimaryOptions();
      const updated=renderTechnicians(saved.technicianId);
      if (single) {
        closeTechnicianModal(true);
        updated?.focus({preventScroll:true});
        showMessage('技師資料已更新。','success');
      } else {
        state.technicianOpener=updated;
        if (kind==='services') editor.serviceIds=fields.serviceIds;
        if (kind==='profile' && !['male','female'].includes(technician.gender) && editor.services) {
          renderTechnicianServiceChoices(saved.allowedServiceIds);
          editor.serviceIds=technicianServiceIds();
          syncDetailServiceAccess(editor);
        }
        showTechnicianModalMessage(kind==='profile'?'基本資料已儲存。':'可服務項目已儲存。','success');
      }
    } catch(e) {
      if (technicianEditorCurrent(editor)) showTechnicianModalMessage(e?.message || '暫時無法儲存，請再試一次。','error');
    } finally {
      state.savingTechnician=false;
      finishPending?.();
      if (!state.technicianEditor || state.technicianEditor===editor) setButtonBusy(button,false,buttonText);
    }
  }

  function orderVersion(rows) {
    return JSON.stringify(rows.map(row=>[row.technicianId,row.updatedAt,row.isActive,row.sortOrder]));
  }

  function orderCurrent(order) {
    return order && state.technicianOrder===order && rosterEditable() && !normalDraftAllowed()
      && order.scope===technicianOrderScope() && order.scope===state.data?.orderScope
      && order.version===orderVersion(state.data.technicians.slice().sort(sortTechnicians));
  }

  function arrangeTechnicianRows(rows,enabled) {
    const panel=document.getElementById('bookingAdminTechnicianOrder');
    const status=document.getElementById('bookingAdminTechnicianOrderStatus');
    const controls=panel.querySelector('[data-order-controls]');
    const scope=technicianOrderScope();
    const previous=state.technicianOrder;
    previous?.cancelDrag?.();
    const byId=new Map(rows.map(row=>[row.technicianId,row]));
    const available=enabled && merchantBooking() && state.idToken && scope===state.data?.orderScope
      && rows.length>1 && byId.size===rows.length && rows.every(row=>row.technicianId && row.updatedAt && !row.pendingActivation);
    const version=orderVersion(rows);
    if(!available || previous?.scope!==scope || previous?.version!==version){
      state.technicianOrder=available ? {scope,version,ids:[...byId.keys()],dirty:false} : null;
      status.textContent=available && previous?.scope===scope && previous.dirty
        ? '技師清單已變更，請重新確認排序。' : '';
    }
    const order=state.technicianOrder;
    const result=order ? order.ids.map(id=>byId.get(id)) : rows;
    if(order)order.dirty=result.some((row,i)=>row!==rows[i]);
    const sortable=order && result.filter(row=>Boolean(row.isActive)===(state.technicianTab==='active')).length>1;
    panel.hidden=!sortable && !order?.dirty && !status.textContent;
    panel.querySelector('[data-order-hint]').hidden=!sortable;
    controls.hidden=!order?.dirty;
    for(const button of controls.querySelectorAll('button'))button.disabled=Boolean(order?.saving);
    return result;
  }

  function bindTechnicianOrder(section) {
    section.querySelector('[data-order-save]').addEventListener('click',saveTechnicianOrder);
    section.querySelector('[data-order-reset]').addEventListener('click',()=>{
      const order=state.technicianOrder;
      if(!orderCurrent(order) || order.saving)return;
      state.technicianOrder=null;
      renderTechnicians();
      document.getElementById('bookingAdminTechnicianOrderStatus').textContent='已恢復上次儲存的排序。';
      focusTechnicianHandle(order.lastMoved);
    });
    window.addEventListener('blur',()=>state.technicianOrder?.cancelDrag?.());
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape')state.technicianOrder?.cancelDrag?.();
    });
  }

  function focusTechnicianHandle(id) {
    const handles=[...document.querySelectorAll('[data-technician-order-handle]')];
    const target=handles.find(button=>button.dataset.technicianOrderHandle===id)
      || handles[0] || document.getElementById(state.technicianTab==='active'?ids.technicianActiveTab:ids.technicianDisabledTab);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function technicianOrderHandle(order,rows,index,row) {
    const technician=rows[index];
    const group=document.createElement('div');
    group.className='booking-admin-order-grip';
    const handle=document.createElement('button');
    handle.type='button';
    handle.dataset.technicianOrderHandle=technician.technicianId;
    handle.setAttribute('aria-label',`調整 ${technician.name} 的排序，第 ${index+1} 位，共 ${rows.length} 位`);
    handle.setAttribute('aria-describedby','bookingAdminTechnicianOrderHint');
    handle.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown Home End');
    handle.setAttribute('aria-expanded','false');
    handle.title='上下拖曳或點選移動';
    let suppressClick=false;
    const actions=document.createElement('div');
    actions.hidden=true;
    group.append(handle,actions);

    // Only visible positions move. An inactive technician keeps its slot when an
    // active one moves and vice versa. Save still carries the whole roster.
    const move=to=>{
      if(order.saving || !handle.isConnected || !orderCurrent(order) || to===index || to<0 || to>=rows.length)return;
      const visible=rows.map(item=>item.technicianId);
      const slots=new Set(visible);
      visible.splice(to,0,visible.splice(index,1)[0]);
      let next=0;
      order.ids=order.ids.map(id=>slots.has(id)?visible[next++]:id);
      order.lastMoved=technician.technicianId;
      order.requestId=null;
      renderTechnicians();
      document.getElementById('bookingAdminTechnicianOrderStatus').textContent=order.dirty
        ? `${technician.name} 已移至第 ${to+1} 位，尚未儲存。` : '已回到上次儲存的排序。';
      focusTechnicianHandle(order.lastMoved);
    };
    for(const [label,to] of [['上移',index-1],['下移',index+1]]){
      const button=document.createElement('button');
      button.type='button';button.textContent=label;
      button.disabled=to<0 || to>=rows.length;
      button.addEventListener('click',()=>move(to));
      actions.append(button);
    }
    function toggle(open) {
      handle.setAttribute('aria-expanded',String(open));
      actions.hidden=!open;
    }
    handle.addEventListener('click',event=>{
      if(!suppressClick || event.detail===0)toggle(actions.hidden);
      suppressClick=false;
    });
    group.addEventListener('focusout',event=>{
      if(!group.contains(event.relatedTarget))toggle(false);
    });
    group.addEventListener('keydown',event=>{
      if(event.key==='Escape'){toggle(false);handle.focus();return;}
      const to={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:rows.length-1}[event.key];
      if(!Number.isInteger(to))return;
      event.preventDefault();
      move(to);
    });
    handle.addEventListener('pointerdown',event=>{
      if(!event.isPrimary || event.button!==0 || order.saving || order.cancelDrag || !orderCurrent(order))return;
      suppressClick=false;
      const pointer=event.pointerId;
      const items=[...row.parentElement.children];
      const bounds=items.map(item=>item.getBoundingClientRect());
      let target=index,dragging=false;
      const cancel=()=>{
        row.classList.remove('order-moving');
        items[target]?.classList.remove('order-before','order-after');
        handle.removeEventListener('pointermove',preview);
        handle.removeEventListener('pointerup',drop);
        handle.removeEventListener('pointercancel',cancel);
        handle.removeEventListener('lostpointercapture',cancel);
        if(handle.hasPointerCapture(pointer))handle.releasePointerCapture(pointer);
        order.cancelDrag=null;
      };
      const preview=e=>{
        if(e.pointerId!==pointer)return;
        if(Math.abs(e.clientX-event.clientX)>=6)suppressClick=true;
        // A page or ancestor may scroll while the pointer stays at the same viewport position.
        const y=e.clientY+bounds[index].top-row.getBoundingClientRect().top;
        if(!dragging && Math.abs(y-event.clientY)<6)return;
        suppressClick=true;
        dragging=true;
        row.classList.add('order-moving');
        items[target].classList.remove('order-before','order-after');
        target=bounds.findIndex(box=>y<box.bottom);
        if(target<0)target=items.length-1;
        if(target!==index)items[target].classList.add(target<index?'order-before':'order-after');
        if(e.type!=='pointermove')return;
        if(e.clientY<36 && target>0)window.scrollBy(0,-24);
        if(e.clientY>window.innerHeight-36 && target<items.length-1)window.scrollBy(0,24);
      };
      const drop=e=>{
        if(e.pointerId!==pointer)return;
        preview(e);
        cancel();
        if(dragging)move(target);
      };
      order.cancelDrag=cancel;
      handle.setPointerCapture(pointer);
      handle.addEventListener('pointermove',preview);
      handle.addEventListener('pointerup',drop);
      handle.addEventListener('pointercancel',cancel);
      handle.addEventListener('lostpointercapture',cancel);
    });
    return group;
  }

  async function saveTechnicianOrder() {
    const order=state.technicianOrder;
    if(!orderCurrent(order) || !order.dirty || order.saving || !state.idToken)return;
    const status=document.getElementById('bookingAdminTechnicianOrderStatus');
    if(state.loading || state.savingTechnician || state.lifecycleBusy || state.restoringTechnicianId || state.disablingTechnicianId){
      status.textContent='技師清單更新中，請稍後再儲存。';
      return;
    }
    const byId=new Map(state.data.technicians.map(row=>[row.technicianId,row]));
    const rows=order.ids.map(id=>[id,byId.get(id).updatedAt]);
    order.requestId ||= crypto.randomUUID();
    order.saving=true;
    status.textContent='正在儲存排序…';
    const finish=window.AdminBookingUX?.begin?.();
    renderTechnicians();
    try{
      const result=await request('admin.booking.resources.technician.reorder',{rows,requestId:order.requestId},true);
      if(!orderCurrent(order))return;
      if(!Array.isArray(result.rows) || result.rows.length!==rows.length || result.rows.some((row,i)=>
        row?.technicianId!==order.ids[i] || row.sortOrder!==i || !row.updatedAt)){
        throw clientError('API_RESPONSE_ERROR','尚未確認儲存結果。');
      }
      state.data.technicians=result.rows.map(({technicianId,sortOrder,updatedAt})=>({
        ...byId.get(technicianId),sortOrder,updatedAt,
      }));
      state.technicianOrder=null;
      // Reorder the choices while preserving any unsaved exclusive selection.
      const selection=Array.isArray(state.primarySelection) ? {primaryTechnicianIds:state.primarySelection}
        : {primaryTechnicianId:document.getElementById(ids.primaryTechnician).value};
      renderPrimaryOptions({...state.data,settings:{...state.data.settings,...selection}});
      renderTechnicians();
      status.parentElement.hidden=false;
      status.textContent='已儲存排序。';
      if(document.activeElement===document.body || status.parentElement.contains(document.activeElement))
        focusTechnicianHandle(order.lastMoved);
      window.dispatchEvent(new CustomEvent('member-admin:technician-order-saved',{detail:{
        business:window.BusinessContext?.slug||state.config?.business,generation:window.BusinessContext?.generation,rows:result.rows,
      }}));
    }catch(error){
      if(!orderCurrent(order))return;
      if(['CONFLICT','PLATFORM_CONFLICT','PLATFORM_REQUEST_CONFLICT'].includes(error.code)){
        state.technicianOrder=null;
        state.data.technicians=[];
        renderPrimaryOptions();
        renderTechnicians();
        await refresh(false);
        if(order.scope===technicianOrderScope())showMessage('技師清單已變更，請重新確認排序。','error');
      }else if(/FORBIDDEN|ADMIN_REQUIRED|FEATURE_DISABLED|TECHNICIAN_UNAVAILABLE|SESSION_INVALID/.test(error.code)){
        state.technicianOrder=null;
        state.data.technicians=[];
        renderPrimaryOptions();
        renderTechnicians();
        showMessage('技師權限已變更，請重新載入。','error');
      }else{
        status.textContent='尚未確認儲存結果，已保留排序，請重試。';
      }
    }finally{
      order.saving=false;
      finish?.();
      if(state.technicianOrder===order)renderTechnicians();
      if(order.refreshAfterSave && order.scope===technicianOrderScope() && rosterEditable())void refresh(false);
    }
  }

  function renderTechnicians(focusTechnicianId = null) {
    let focusButton = null;
    const access = technicianEditorAccess();
    const editable = access.roster;
    const draft=state.normalDraftRoster?.allowed()?state.normalDraftRoster:null;
    const canOpenEditor = Boolean(draft?.loaded || editable || access.profile || access.services || access.parameters);
    const settings = document.getElementById(ids.settingsForm);
    if (settings) {
      settings.hidden = !editable&&!draft?.rulesReady();
      settings.classList.toggle('hidden',settings.hidden);
      const note=settings.querySelector('[data-resource-policy-note]');
      if(note&&draft&&!bookingGranted()){note.textContent='預約功能尚未啟用；設定開通後才套用於新建及修改預約，既有預約不改寫。';note.dataset.parked='true';}
      else if(note?.dataset.parked==='true'){note.replaceChildren('儲存後套用於新建及修改預約。',document.createElement('br'),'既有預約不會自動改寫。');delete note.dataset.parked;}
    }
    const list = document.getElementById(ids.technicianList);
    if (!list) return;
    const add=document.getElementById(ids.technicianNew);
    if(add){
      add.hidden=draft?!draft.loaded:!state.idToken||!editable;
      add.classList.toggle('hidden',add.hidden);
      add.textContent=merchantBooking()?'手動新增未綁 LINE 技師':'＋ 新增技師';
    }

    const source=normalDraftAllowed()?(draft?.rows||[]):state.data?.technicians;
    const allRows=arrangeTechnicianRows(Array.isArray(source)?source.slice().sort(sortTechnicians):[],editable && !draft);
    const order=state.technicianOrder;
    list.inert=Boolean(order?.saving);
    if(add)add.disabled=Boolean(order?.saving);
    const activeRows = allRows.filter((item) => item.isActive);
    const disabledRows = allRows.filter((item) => !item.isActive);
    const rows = state.technicianTab === 'disabled' ? disabledRows : activeRows;
    const designationSettings=draft?draft.settings:state.data?.settings;
    const primaryIds=configuredExclusiveIds(designationSettings);
    const designationName='活動專屬技師';
    const manager = lifecycleManager();
    const bindings = manager?.business === state.applicantsScope
      ? new Map(state.applicants.filter(a => a.technicianId).map(a => [a.technicianId, a]))
      : new Map();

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

    rows.forEach((technician,index) => {
      const row = document.createElement('div');
      row.className = `booking-admin-technician-row${technician.isActive ? '' : ' inactive'}`;

      if(order && rows.length>1) {
        row.classList.add('booking-admin-order-row');
        row.append(technicianOrderHandle(order,rows,index,row));
      }
      const edit = document.createElement(canOpenEditor ? 'button' : 'div');
      edit.className = 'booking-admin-technician-row-main';
      if (canOpenEditor) {
        edit.type = 'button';
        edit.dataset.bookingAdminAction = 'edit-technician';
        edit.setAttribute('aria-label', `修改技師 ${technician.name || ''}`);
        edit.addEventListener('click', () => draft?void draft.openEditor(edit,technician):openEditTechnicianModal(technician, edit));
        if (technician.technicianId === focusTechnicianId) focusButton=edit;
      }

      const copy = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = String(technician.name || '未命名技師');
      const meta = document.createElement('small');
      const tags = [technician.isActive ? (draft?'設定公開':'已公開') : '已停用'];
      if (primaryIds.includes(technician.technicianId)) tags.push(designationName);
      if(draft&&technician.pendingActivation===true)tags.push('預存・未生效');
      tags.push(technician.gender === 'female' ? '女性技師' : technician.gender === 'male' ? '男性技師' : '性別未設定');
      tags.push(Array.isArray(technician.allowedServiceIds) ? `可服務 ${technician.allowedServiceIds.length} 項` : '沿用全部項目');
      meta.textContent = tags.join(' · ');
      copy.append(name, meta);
      if (canOpenEditor) {
        const hint = document.createElement('small');
        hint.className = 'booking-admin-technician-edit-label';
        hint.textContent = '修改技師';
        copy.append(hint);
      }

      const badge = document.createElement('span');
      badge.className = `booking-admin-resource-status ${technician.isActive ? 'active' : 'inactive'}`;
      badge.textContent = primaryIds.includes(technician.technicianId) ? designationName : technician.isActive ? (draft?'待開通':'公開') : '停用';
      edit.append(copy, badge);
      row.append(edit);
      if (!editable) {
        if(draft&&technician.pendingActivation===true){
          const discard=document.createElement('button');
          discard.type='button';discard.className='button button-outline';discard.textContent='撤回預存資料';
          const keep=document.createElement('button');
          keep.type='button';keep.className='button button-outline';keep.hidden=true;keep.textContent='保留預存資料';
          keep.addEventListener('click',()=>{keep.hidden=true;discard.textContent='撤回預存資料';discard.focus();});
          discard.addEventListener('click',()=>{
            if(keep.hidden){
              keep.hidden=false;discard.textContent='確認撤回預存資料';
              showMessage('撤回只會清除技師資料草稿。尚未發布的新技師也會撤回預存班表及休假。','success');
            }else void draft.discard(technician,discard,keep);
          });row.append(discard,keep);
        }
        list.append(row);
        return;
      }
      const statusBusy = Boolean(state.restoringTechnicianId || state.disablingTechnicianId || state.lifecycleBusy);
      const statusAction = document.createElement('button');
      statusAction.type = 'button';
      statusAction.className = 'button button-outline booking-admin-technician-status-action';
      statusAction.dataset.bookingAdminAction = technician.isActive ? 'disable-technician' : 'restore-technician';

      if (technician.isActive) {
        const isPrimary = primaryIds.includes(technician.technicianId);
        statusAction.textContent = state.disablingTechnicianId === technician.technicianId ? '停用中…' : '停用';
        statusAction.disabled = statusBusy || isPrimary;
        if (isPrimary) {
          statusAction.title = '活動專屬技師需先解除指定後才能停用';
          statusAction.setAttribute('aria-label', `活動專屬技師 ${technician.name || ''} 需先解除活動專屬技師指定才能停用`);
        } else {
          statusAction.addEventListener('click', () => disableTechnician(technician, statusAction));
        }
      } else {
        statusAction.textContent = state.restoringTechnicianId === technician.technicianId ? '恢復中…' : '恢復公開';
        statusAction.disabled = statusBusy;
        statusAction.addEventListener('click', () => restoreTechnician(technician, statusAction));
      }

      row.append(statusAction);
      const binding = bindings.get(technician.technicianId);
      if (manager?.request && !primaryIds.includes(technician.technicianId) && (binding?.entranceSuspended || (!binding && !technician.isActive))) {
        if (!binding) row.classList.add('booking-admin-technician-manual-removal-row');
        row.append(rosterLifecycleControl('remove', technician, binding?.id || ''));
      } else if (manager?.request && manager.business === state.applicantsScope && !binding && technician.isActive) {
        const hint = document.createElement('small');
        hint.className = 'booking-admin-technician-removal-hint';
        row.classList.add('booking-admin-technician-manual-removal-row');
        hint.textContent = primaryIds.includes(technician.technicianId)
          ? '要移除這位技師，請先解除活動專屬技師指定。'
          : '要移除這位技師，請先停用，再到「停用」清單。';
        row.append(hint);
      }
      list.append(row);
    });
    return focusButton;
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
    const manualRemoval = remove && !applicationId;
    if (manualRemoval) root.classList.add('booking-admin-technician-manual-removal');
    const start = button(remove ? (manualRemoval ? '移除技師' : '移除') : '取消分配', 'button button-outline');
    start.dataset.bookingAdminAction = remove ? 'remove-technician' : 'unlink-technician';
    start.disabled = state.lifecycleBusy || !technician?.updatedAt;
    start.setAttribute('aria-expanded','false');
    const prompt = document.createElement('div');
    prompt.hidden = true;
    const title = document.createElement('p');
    if (manualRemoval) {
      const heading = document.createElement('strong');
      heading.textContent = `移除「${technician.name || '未命名技師'}」？`;
      title.append(heading);
    }
    const note = document.createElement('p');
    note.textContent = manualRemoval
      ? '會移除技師資料、上班時間與休假。歷史預約會保留。'
      : remove
      ? technician.isActive
        ? '確定停用並移除這位技師？LINE 分配、上班時間與休假會一併解除，歷史預約會保留。'
        : '確定移除這位已停用技師？若仍有 LINE 分配，也會解除並移除原本的上班時間與休假。歷史預約會保留。'
      : '確定取消 LINE 技師分配？原本設定的上班時間與休假會移除，原申請仍維持已核准。';
    const feedback = document.createElement('p');
    feedback.className = 'form-message';
    feedback.setAttribute('role','alert');
    feedback.tabIndex = -1;
    const clearFeedback = () => { feedback.textContent = ''; feedback.hidden = true; };
    clearFeedback();
    const back = button('返回', 'button button-outline');
    const confirm = button(remove ? '確定移除' : '確定取消分配', 'button button-dark');
    const setOpen = open => {
      clearFeedback();
      start.setAttribute('aria-expanded',String(open));
      prompt.hidden = !open;
      (open ? (manualRemoval ? back : confirm) : start).focus();
    };
    start.addEventListener('click',()=>setOpen(true));
    back.addEventListener('click',()=>setOpen(false));
    confirm.addEventListener('click',()=>{
      clearFeedback();
      void applyRosterLifecycle(mode,technician,applicationId,confirm,back,start,feedback);
    });
    if (manualRemoval) prompt.append(title);
    prompt.append(note,feedback,back,confirm);
    root.append(start,prompt);
    return root;
  }

  async function applyRosterLifecycle(mode, row, applicationId, button, back, start, feedback) {
    const session = lifecycleManager();
    const remove = mode === 'remove';
    const technicianId = String(row?.technicianId || '');
    const expectedUpdatedAt = remove ? row?.updatedAt : document.getElementById(ids.technicianExpectedUpdatedAt)?.value;
    if (!rosterEditable() || !session?.request || !technicianId || !expectedUpdatedAt ||
        state.lifecycleBusy || state.savingTechnician || state.restoringTechnicianId || state.disablingTechnicianId) return;
    if (!remove && (document.getElementById(ids.technicianId)?.value !== technicianId ||
        session.business !== state.applicantsScope ||
        !state.applicants.some(a => a.id === applicationId && a.technicianId === technicianId))) return;
    const current = () => rosterEditable() && window.BusinessContext?.generation === session.generation &&
      String(window.BusinessContext?.slug || state.config?.business || '') === session.business;
    const action = 'platform.technician.roster.' + mode;
    const payload = { technicianId, expectedUpdatedAt, ...(applicationId ? {expectedApplicationId:applicationId} : {}) };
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
        renderLinkedTechnician();
        configureAvailability(technicianId);
      }
      message(remove ? '技師已從名冊移除，歷史預約仍保留。' : '已取消分配並移除原上班時間與休假。','success');
      window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
      window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-opened'));
      if (remove) document.getElementById(state.technicianTab === 'disabled' ? ids.technicianDisabledTab : ids.technicianActiveTab)?.focus();
      else document.getElementById(ids.technicianModalClose)?.focus({preventScroll:true});
    } catch (error) {
      if (current()) {
        const fallback = error?.message || '目前無法確認操作結果，請再試。';
        if (remove && feedback.isConnected) {
          feedback.textContent = error?.code === 'TECHNICIAN_PAIRING_BOOKING_CONFLICT'
            ? '這位技師仍有未完成或未結算的預約，暫時無法移除。請先到「預約處理」處理這些預約，再返回移除。'
            : fallback;
          feedback.hidden = false;
          feedback.focus();
        } else message(fallback,'error');
      }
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
    if (!rosterEditable()) return;
    const technicianId = String(technician?.technicianId || '');
    const expectedUpdatedAt = String(technician?.updatedAt || '');
    const primaryIds=configuredExclusiveIds(state.data?.settings);
    if (!technicianId || !expectedUpdatedAt || state.disablingTechnicianId || state.restoringTechnicianId) return;
    if (primaryIds.includes(technicianId)) {
      showMessage('活動專屬技師不可直接停用，請先解除指定。', 'error');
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
        lifecycleOnly: true,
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
    if (!rosterEditable()) return;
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
        lifecycleOnly: true,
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

  function canUseCombinedTechnicianEditor(draftRoster=state.draftRosterContext) {
    return Boolean(draftRoster || !merchantBooking() || window.NativeAdminWorkbench ||
      (detailEditable('profile') && detailEditable('services')));
  }

  function setTechnicianEditorMode(form, mode, editor=null) {
    form.dataset.technicianEditorMode=mode;
    const profile=editor?.profile ?? mode!=='roster';
    const services=editor?.services ?? mode!=='roster';
    const roster=editor?.roster ?? true;
    const restrict=(selector,show)=>{
      const section=form.querySelector(selector);
      section.hidden=!show;
      section.classList.toggle('hidden',!show);
      for(const field of section.querySelectorAll('input,select,button')) field.disabled=!show;
    };
    restrict('.booking-admin-technician-identity-fields',profile);
    restrict('.booking-admin-technician-gender-field',profile);
    restrict('.booking-admin-technician-services',services);
    restrict('.booking-admin-technician-publication',editor?.combined ?? mode!=='roster');
    const identity=form.querySelector('#bookingAdminTechnicianIdentity');
    identity.hidden=!profile && !roster;
    identity.classList.toggle('hidden',identity.hidden);
    form.querySelector('#bookingAdminTechnicianIdentityHeading').textContent=profile?'基本資料':'LINE 設定';
    const split=editor && !editor.combined && (roster || profile && services);
    for(const btn of form.querySelectorAll('[data-technician-detail-save]'))
      btn.hidden=!split || !editor[btn.dataset.technicianDetailSave];
    form.querySelector('[data-technician-service-prerequisite]').hidden=true;
    form.querySelector('.booking-admin-technician-service-toolbar').hidden=false;
    document.getElementById(ids.technicianServices).hidden=false;
    document.getElementById(ids.technicianSave).hidden=Boolean(editor && !roster && (split || !profile && !services));
    const description=document.getElementById(ids.technicianTitle)?.nextElementSibling;
    if(description)description.textContent=editor?.combined || !editor?'設定基本資料、可服務項目與公開狀態。'
      : '只顯示你可修改的設定。';
  }

  function openEditTechnicianModal(technician, opener, draftRoster=null) {
    const access=technicianEditorAccess();
    if (draftRoster ? !draftRoster.allowed() : !(access.roster || access.profile || access.services || access.parameters)) return;
    const form = document.getElementById(ids.technicianForm);
    if (!form || !technician) return;
    state.draftRosterContext=draftRoster;
    state.stopAvailability?.();
    form.reset();
    const editor=draftRoster ? null : {...access,technician,generation:window.BusinessContext?.generation,slug:window.BusinessContext?.slug};
    state.technicianEditor=editor;
    const rosterOnly=editor && !editor.combined;
    setTechnicianEditorMode(form, rosterOnly ? 'roster' : 'edit',editor);
    initialAvailability(false);
    document.getElementById(ids.technicianId).value = String(technician.technicianId || '');
    renderLinkedTechnician();
    document.getElementById(ids.technicianExpectedUpdatedAt).value = String(technician.updatedAt || '');
    document.getElementById(ids.technicianName).value = String(technician.name || '');
    document.getElementById(ids.technicianActive).checked = Boolean(technician.isActive);
    document.getElementById(ids.technicianGender).value = ['male','female'].includes(technician.gender) ? technician.gender : '';
    if (!editor || editor.services) renderTechnicianServiceChoices(technician.allowedServiceIds);
    else document.getElementById(ids.technicianServices).replaceChildren();
    if (editor) {
      editor.serviceIds=technicianServiceIds();
      syncDetailServiceAccess(editor);
    }
    document.getElementById(ids.technicianTitle).textContent = configuredExclusiveIds(state.data?.settings).includes(technician.technicianId) ? '修改活動專屬技師' : '修改技師';
    document.getElementById(ids.technicianSave).textContent = draftRoster?'預存技師設定'
      : rosterOnly && editor.roster && (editor.profile || editor.services) ? '儲存班表與 LINE' : '儲存修改';
    showTechnicianModal(opener);
    if(!draftRoster && (access.roster||access.parameters))configureAvailability(technician.technicianId);
    else if(draftRoster&&draftRoster===state.normalDraftRoster)configureAvailability(technician.technicianId,{allowed:id=>
      state.draftRosterContext===draftRoster&&draftRoster.allowed()&&document.getElementById(ids.technicianId)?.value===id});
  }

  function openNewTechnicianModal(opener,draftRoster=null) {
    if(draftRoster?!draftRoster.allowed():!rosterEditable())return;
    state.draftRosterContext=draftRoster;
    state.technicianEditor=null;
    state.stopAvailability?.();
    const form = document.getElementById(ids.technicianForm);
    if (!form) return;
    form.reset();
    setTechnicianEditorMode(form, 'create');
    initialAvailability(!draftRoster && merchantBooking());
    document.getElementById(ids.technicianId).value = '';
    renderLinkedTechnician();
    document.getElementById(ids.technicianExpectedUpdatedAt).value = '';
    document.getElementById(ids.technicianActive).checked = true;
    document.getElementById(ids.technicianGender).value = '';
    renderTechnicianServiceChoices([]);
    document.getElementById(ids.technicianTitle).textContent = merchantBooking()?'手動新增未綁 LINE 技師':'新增技師';
    document.getElementById(ids.technicianSave).textContent = draftRoster?'預存技師設定':'儲存修改';
    showTechnicianModal(opener);
  }

  function renderLinkedTechnician() {
    const business = String(window.BusinessContext?.slug || state.config?.business || '');
    const technicianId = document.getElementById(ids.technicianId)?.value || '';
    const roster = !state.technicianEditor || state.technicianEditor.roster;
    const known = Boolean(roster && !state.draftRosterContext && business && business === state.applicantsScope);
    const current = known && technicianId && state.applicants.find(row => row.technicianId === technicianId);
    const caption = document.getElementById('bookingAdminTechnicianLineName');
    caption.hidden = Boolean(!roster || state.draftRosterContext || !business || !technicianId);
    caption.textContent = caption.hidden ? '' : !known ? '尚未取得 LINE 分配資料' :
      current ? 'LINE：' + lineDisplayName(current) : '尚未綁定 LINE';

    const assignment = document.getElementById('bookingAdminTechnicianAssignment');
    const select = document.getElementById('bookingAdminTechnicianApplicant');
    const confirmation = document.getElementById('bookingAdminTechnicianConfirmReplacement');
    const hint = document.getElementById('bookingAdminTechnicianAssignmentHint');
    const candidates = known && technicianId ? state.applicants.filter(row => row.assignable === true && !row.technicianId) : [];
    const assignable = Boolean(known && technicianId && lifecycleManager()?.request && candidates.length);
    const key = JSON.stringify([business, technicianId, current?.id || '', candidates.map(row => [row.id, lineDisplayName(row)])]);
    if (key !== select.dataset.rosterKey) {
      const selected = select.value;
      const identity = JSON.stringify([business, technicianId, current?.id || '']);
      const hadSameIdentity = identity === select.dataset.rosterIdentity;
      select.dataset.rosterKey = key;
      select.dataset.rosterIdentity = identity;
      select.replaceChildren(new Option('不變更 LINE 分配', ''),
        ...candidates.map(row => new Option(lineDisplayName(row), row.id)));
      select.value = hadSameIdentity && candidates.some(row => row.id === selected) ? selected : '';
      if (!select.value) confirmation.checked = false;
    }
    assignment.hidden = !assignable;
    select.disabled = !assignable;
    document.getElementById('bookingAdminTechnicianReplacement').hidden = !current || !select.value;
    hint.textContent = current ? '可更換為尚未分配的已核准帳號；有尚未結束的預約時不能更換。'
      : '只列出此商家尚未分配、已核准且可使用目前 LINE 入口的帳號。';

    const unlink = document.getElementById('bookingAdminTechnicianUnlink');
    if (!unlink) return;
    const row = state.data?.technicians?.find(row => row.technicianId === technicianId);
    const controlKey = !state.draftRosterContext && current && row && lifecycleManager()?.request ? current.id + ':' + technicianId : '';
    if (controlKey !== (unlink.dataset.lifecycleKey || '')) {
      unlink.dataset.lifecycleKey = controlKey;
      unlink.replaceChildren(...(controlKey ? [rosterLifecycleControl('unlink',row,current.id)] : []));
    }
    unlink.hidden = !controlKey;
  }

  function lineDisplayName(account) {
    const name = typeof account?.displayName === 'string' ? account.displayName.trim() : '';
    return name && !/^U[0-9a-f]{32}$/i.test(name) ? name : '未提供 LINE 名稱';
  }

  function updateTechnicianServiceCatalog(services) {
    const next = services.filter(service => service?.serviceId && service.serviceId !== STORE_SERVICE_ID)
      .map(({serviceId, title, serviceType}) => ({serviceId, title, serviceType}));
    if (JSON.stringify(next) === JSON.stringify(state.serviceCatalog)) return;
    state.serviceCatalog = next;
    const modal = document.getElementById(ids.technicianModal);
    const root = document.getElementById(ids.technicianServices);
    if (!root || !modal || modal.classList.contains('hidden') || root.closest('fieldset').hidden || root.hidden) return;

    const inputs = [...root.querySelectorAll('input[type="checkbox"]')];
    const editor=state.technicianEditor;
    const focused = inputs.includes(document.activeElement) ? document.activeElement.value : null;
    // Keep the unsaved checkboxes and other editor fields; a new item is never
    // automatically assigned to a technician who is already being edited.
    if (!inputs.length && editor?.services && !editor.combined) {
      renderTechnicianServiceChoices(editor.technician.allowedServiceIds);
      editor.serviceIds=technicianServiceIds();
    } else renderTechnicianServiceChoices(inputs.filter(input => input.checked).map(input => input.value));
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
    renderTechnicianServiceGroups(root, selectedIds);
    updateTechnicianServiceCount();
  }

  function renderTechnicianServiceGroups(root, selectedIds) {
    const services=state.serviceCatalog;
    const checkboxes=[];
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
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', type);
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
        checkboxes.push(checkbox);
      }
      group.append(heading, options);
      root.appendChild(group);
    }
    return checkboxes;
  }

  function updateTechnicianServiceCount() {
    const options = document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]') || [];
    const checked = [...options].filter((input) => input.checked).length;
    const count = document.getElementById('bookingAdminTechnicianServicesCount');
    if (count) count.textContent = '已選 ' + checked + ' / 共 ' + options.length + ' 項';
    document.getElementById(ids.technicianForm)?.querySelectorAll('[data-technician-select]').forEach((button) => { button.disabled = options.length === 0; });
  }

  function normalDraftAllowed(){return window.BusinessWorkspace?.allowsNormalRootTechnicianDraft?.()===true;}

  // Disabled public modules are not live roster permissions. Root may use the
  // *same* roster and editor to stage settings, with independently scoped data.
  function mountNormalRootDraftRoster() {
    if(!window.NativeAdminWorkbench)return;
    const panel=document.getElementById('technicianPanel'),subpanel=document.getElementById('bookingAdminTechniciansPanel');
    if(!panel||!subpanel)return;
    const currentScope=()=>normalDraftAllowed()&&window.NativeAdminWorkbench.getSession()?.config?.business||'';
    const visible=()=>!panel.hidden&&!panel.classList.contains('hidden')&&!subpanel.classList.contains('hidden');
    let scope='',generation,revision=0,loading=false,opening=false,discarding=false;
    const draft={loaded:false,rows:[],settings:{},services:[],enabled:normalDraftAllowed,
      allowed:()=>Boolean(scope&&currentScope()===scope&&generation===window.BusinessContext?.generation&&visible()),
      revision:()=>revision,
      rulesReady:()=>draft.allowed()&&draft.loaded&&Number.isFinite(Date.parse(draft.settings.updatedAt))&&Number.isInteger(draft.settings.maxPartySize)&&draft.settings.maxPartySize>=1&&draft.settings.maxPartySize<=10,
      async reload(force=false){
        if(!draft.allowed()||loading||opening||(!force&&draft.loaded))return false;
        const version=++revision;
        loading=true;
        try{
          const result=await window.NativeAdminWorkbench.request('admin.booking.resources.bootstrap',{});
          if(version!==revision||!draft.allowed())return false;
          draft.rows=(Array.isArray(result.technicians)?result.technicians:[]).filter(row=>typeof row?.technicianId==='string'&&typeof row?.name==='string');
          draft.settings=result.settings||{};
          draft.services=Array.isArray(result.services)?result.services:[];
          draft.loaded=true;
          if(draft.rulesReady()){renderResourceFields(draft.settings);renderPrimaryOptions({settings:draft.settings,technicians:draft.rows},true);}
          renderTechnicians();return true;
        }catch(error){if(version===revision&&draft.allowed())showMessage(error?.message||'無法載入技師清單，請重新整理。','error');}
        finally{if(version===revision)loading=false;}
        return false;
      },
      async openEditor(opener,row){
        if(!draft.allowed()||!draft.loaded||loading||opening||discarding||state.savingTechnician)return;
        const version=revision;opening=true;
        try{
          const catalog=await window.NativeAdminWorkbench.request('admin.booking.manage.bootstrap',{});
          if(version!==revision||!draft.allowed())return;
          updateTechnicianServiceCatalog(Array.isArray(catalog.services)?catalog.services.filter(service=>service.isActive===true):draft.services);
          if(row)openEditTechnicianModal(row,opener,draft);else openNewTechnicianModal(opener,draft);
        }catch(error){if(version===revision&&draft.allowed())showMessage(error?.message||'無法載入可服務項目。','error');}
        finally{if(version===revision)opening=false;}
      },
      saved(row){
        if(!draft.allowed())return;
        const i=draft.rows.findIndex(item=>item.technicianId===row.technicianId);
        if(i===-1)draft.rows.push(row);else draft.rows[i]=row;
        draft.rows.sort(sortTechnicians);
        if(draft.rulesReady())renderPrimaryOptions({settings:draft.settings,technicians:draft.rows},true);
        renderTechnicians(row.technicianId)?.focus({preventScroll:true});
        showMessage('已預存技師設定，開通後才生效。','success');
      },
      async discard(row,button,keep){
        if(!draft.allowed()||loading||discarding||opening||state.savingTechnician||row.pendingActivation!==true)return;
        const version=revision,discardScope=scope,discardGeneration=generation;discarding=true;button.disabled=keep.disabled=true;
        try{
          const result=await window.NativeAdminWorkbench.request('admin.booking.resources.technician.discard-draft',{
            technicianId:row.technicianId,expectedUpdatedAt:row.updatedAt,requestId:crypto.randomUUID()
          });
          if(version!==revision||!draft.allowed())return;
          if(result?.discarded!==true||result.technicianId!==row.technicianId)throw Error('無法確認是否撤回，請重新載入。');
          draft.loaded=false;draft.rows=[];renderTechnicians();
          await draft.reload(true);
        }catch(error){if(version===revision&&draft.allowed())showMessage(error?.message||'無法撤回，請重新載入。','error');}
        finally{if(scope===discardScope&&generation===discardGeneration){discarding=false;button.disabled=keep.disabled=false;keep.hidden=true;button.textContent='撤回預存資料';}}
      }
    };
    state.normalDraftRoster=draft;
    function sync(){
      const next=visible()?currentScope():'';
      const nextGeneration=window.BusinessContext?.generation;
      if(next!==scope||nextGeneration!==generation){
        revision++;scope=next;generation=nextGeneration;loading=opening=discarding=false;
        draft.loaded=false;draft.rows=[];draft.settings={};draft.services=[];
        if(state.draftRosterContext===draft)closeTechnicianModal(true);
        renderTechnicians();
      }
      if(draft.allowed())void draft.reload();
    }
    const observer=new MutationObserver(sync);
    observer.observe(panel,{attributes:true,attributeFilter:['hidden','class']});
    observer.observe(subpanel,{attributes:true,attributeFilter:['hidden','class']});
    window.addEventListener('member-admin:features-updated',sync);
    window.addEventListener('native-admin:access-ended',sync);
    sync();
  }

  function mountClosedTechnicianScheduling(roster) {
    if(!roster||!window.NativeAdminWorkbench)return;
    const root=document.createElement('details');
    root.className='booking-admin-resource-box';
    root.dataset.rootTechnicianScheduling='';
    root.innerHTML=`<summary><strong>預存技師班表</strong> <small>開通後才生效</small></summary>
      <p>先選擇技師，再分別預存上班時段與休假日期。預約及技師功能都開通後，才會套用設定。</p>
      <p data-load-status role="status" aria-live="polite"></p>
      <button type="button" class="button button-outline" data-retry-roster hidden>重新載入技師名單</button>
      <label>選擇要設定班表的技師<select disabled><option value="">請選擇技師</option></select></label>
      <div class="booking-admin-actions">
        <button type="button" class="button button-outline" data-closed-edit-profile disabled>修改技師資料</button>
        <button type="button" class="button button-outline" data-closed-add-profile disabled>新增技師</button>
        <button type="button" class="button button-outline" data-discard-profile hidden>撤回預存技師資料</button>
        <button type="button" class="button button-outline" data-keep-profile hidden>保留預存技師資料</button>
      </div>
      <details class="booking-admin-resource-box" hidden><summary>上班與休假設定</summary><div></div></details>`;
    const select=root.querySelector('select'),status=root.querySelector('[data-load-status]');
    const retry=root.querySelector('[data-retry-roster]');
    const panel=root.querySelector('details'),body=panel.querySelector('div');
    const edit=root.querySelector('[data-closed-edit-profile]'),add=root.querySelector('[data-closed-add-profile]');
    const parked=()=>roster.dataset.catalogOnly==='true'&&window.BusinessWorkspace?.allowsTechnicianSchedulePreparation?.()===true;
    const discard=root.querySelector('[data-discard-profile]'),keep=root.querySelector('[data-keep-profile]');
    let requestRevision=0, loaded=false, loading=false, technicianRows=[], services=[], discarding=false, armed=false;
    const selectedRow=()=>technicianRows.find(row=>row.technicianId===select.value);
    const syncActions=()=>{
      edit.disabled=discarding||!loaded||!select.value;add.disabled=discarding||!loaded;
      discard.hidden=selectedRow()?.pendingActivation!==true;
      discard.disabled=discarding||!loaded;
      keep.hidden=discard.hidden||!armed;
      keep.disabled=discarding;
      discard.textContent=armed?'確認撤回預存技師資料':'撤回預存技師資料';
    };
    function paintOptions(value=''){
      select.replaceChildren(new Option('請選擇技師',''),...technicianRows.map(row=>new Option(row.name+(row.pendingActivation?'（預存）':''),row.technicianId)));
      select.value=value;select.disabled=select.options.length<=1;syncActions();
    }
    const draftRoster={get rows(){return technicianRows;},allowed:()=>root.isConnected&&root.open&&parked(),
      reload:()=>{loaded=false;return loadRoster();},saved:row=>{
      const i=technicianRows.findIndex(t=>t.technicianId===row.technicianId);
      if(i<0)technicianRows.push(row);else technicianRows[i]=row;
      technicianRows.sort(sortTechnicians);paintOptions(row.technicianId);
      if(i<0)openSelectedAvailability();
      status.textContent='已預存技師設定，開通後才生效。';
      edit.focus({preventScroll:true});
    }};
    function sync(){
      root.hidden=!parked();
      root.classList.toggle('hidden',root.hidden);
      if(root.hidden){
        requestRevision++;loaded=false;loading=false;
        if(select.value)state.stopAvailability?.();
        select.value='';select.disabled=true;root.open=false;status.textContent='';
        retry.hidden=true;retry.removeAttribute('aria-disabled');
        technicianRows=[];services=[];discarding=armed=false;syncActions();
        if(state.draftRosterContext===draftRoster)closeTechnicianModal(true);
      }
    }
    async function loadRoster(preferred){
      if(!root.open||!parked()||loaded||loading)return;
      const revision=++requestRevision,generation=window.BusinessContext?.generation;
      loading=true;retry.setAttribute('aria-disabled','true');status.textContent='正在載入技師名單…';
      try{
        const data=await window.NativeAdminWorkbench.request('admin.booking.resources.bootstrap',{});
        if(revision!==requestRevision||generation!==window.BusinessContext?.generation||!parked())return;
        technicianRows=(Array.isArray(data.technicians)?data.technicians:[])
          .filter(row=>typeof row?.technicianId==='string'&&typeof row?.name==='string').sort(sortTechnicians);
        services=Array.isArray(data.services)?data.services:[];
        loaded=true;
        const restoreFocus=document.activeElement===retry;
        retry.hidden=true;
        paintOptions(typeof preferred==='string'?preferred:'');
        if(restoreFocus&&root.open)(select.disabled?add:select).focus();
        if(select.value)openSelectedAvailability();else panel.hidden=true;
        status.textContent=select.disabled?'目前沒有可設定班表的技師。':'';
        return true;
      }catch(error){
        if(revision===requestRevision&&generation===window.BusinessContext?.generation&&parked()){
          status.textContent='無法載入技師名單。請重新載入後再試。';
          retry.hidden=false;
        }
      }finally{
        if(revision===requestRevision){loading=false;retry.removeAttribute('aria-disabled');}
      }
    }
    root.addEventListener('toggle',loadRoster);
    retry.addEventListener('click',()=>void loadRoster(select.value));
    async function prepareEditor(opener,technician=null){
      if(opener.disabled||!draftRoster.allowed())return;
      const revision=requestRevision,generation=window.BusinessContext?.generation;
      edit.disabled=add.disabled=true;
      try{
        const catalog=await window.NativeAdminWorkbench.request('admin.booking.manage.bootstrap',{});
        if(revision!==requestRevision||generation!==window.BusinessContext?.generation||!draftRoster.allowed())return;
        updateTechnicianServiceCatalog(Array.isArray(catalog.services)?catalog.services.filter(row=>row.isActive===true):services);
        if(technician)openEditTechnicianModal(technician,opener,draftRoster);
        else openNewTechnicianModal(opener,draftRoster);
      }catch(error){if(revision===requestRevision&&draftRoster.allowed())status.textContent=error?.message||'無法載入可服務項目。';}
      finally{if(revision===requestRevision)syncActions();}
    }
    edit.addEventListener('click',()=>void prepareEditor(edit,technicianRows.find(row=>row.technicianId===select.value)));
    add.addEventListener('click',()=>void prepareEditor(add));
    function openSelectedAvailability(){
      armed=false;syncActions();state.stopAvailability?.();
      if(!select.value||!parked()){panel.hidden=true;return;}
      configureAvailability(select.value,{panel,body,allowed:id=>parked()&&select.value===id});
      if(!panel.hidden)panel.open=true;
    }
    select.addEventListener('change',openSelectedAvailability);
    keep.addEventListener('click',()=>{
      armed=false;syncActions();status.textContent='已保留預存技師資料。';discard.focus();
    });
    discard.addEventListener('click',async()=>{
      const row=selectedRow();
      if(discarding||!draftRoster.allowed()||row?.pendingActivation!==true)return;
      if(!armed){
        armed=true;syncActions();
        status.textContent='撤回只會清除技師資料草稿。尚未發布的新技師，也會一併撤回其預存班表和休假。';
        return;
      }
      const generation=window.BusinessContext?.generation;
      discarding=true;select.disabled=true;syncActions();
      try{
        const result=await window.NativeAdminWorkbench.request('admin.booking.resources.technician.discard-draft',{
          technicianId:row.technicianId,expectedUpdatedAt:row.updatedAt,requestId:crypto.randomUUID()
        });
        if(generation!==window.BusinessContext?.generation||!parked())return;
        if(result?.discarded!==true||result.technicianId!==row.technicianId)throw Error('無法確認是否撤回，請重新載入技師名單。');
        armed=false;loaded=false;state.stopAvailability?.();
        if(await loadRoster(row.technicianId))status.textContent='已撤回預存技師資料。';
      }catch(error){
        if(generation===window.BusinessContext?.generation&&parked()){
          armed=false;
          status.textContent=error?.message||'無法撤回，請重新載入技師名單。';
        }
      }finally{
        if(generation===window.BusinessContext?.generation&&parked()){
          discarding=false;select.disabled=!loaded||select.options.length<=1;syncActions();
          if(discard.hidden)select.focus();
        }
      }
    });
    roster.insertBefore(root,roster.firstChild);sync();
    window.addEventListener('member-admin:features-updated',sync);
  }

  function configureAvailability(technicianId,draftContext=null) {
    state.stopAvailability?.();
    const panel=draftContext?.panel||document.getElementById('bookingAdminTechnicianAvailability');
    const body=draftContext?.body||document.getElementById('bookingAdminTechnicianAvailabilityBody');
    const business=String(window.BusinessContext?.slug||state.config?.business||'');
    const generation=window.BusinessContext?.generation;
    if(!panel||!body||!technicianId||!business||!window.TechnicianPortalAdmin?.managerRequest)return;
    const request=window.TechnicianPortalAdmin.managerRequest(business);
    const editor=draftContext?null:state.technicianEditor;
    const withRoster=Boolean(draftContext||editor?.roster);
    const withParameters=editor?.parameters===true;
    if (editor?.roster) state.profileSetupPending = true;
    if (!draftContext) panel.querySelector('summary').textContent=withRoster?(withParameters?'上班時段、休假與預約參數':'上班時段與休假'):'預約參數';
    panel.hidden=false;panel.classList.remove('hidden');
    if(!withRoster)panel.open=true;
    let current=true,busy=false,version='',month='',vacations=[],noLeaveMonths=null,originalSchedule=null,profileSetup=null;
    let vacationHorizon='',lastSavedEnd='';
    const lastVacationDay=today=>vacationHorizon||shift(today,vacationHorizonDays);
    // Saved leave may outlive a shorter policy. It extends navigation, never the limit for additions.
    const browseThrough=limit=>lastSavedEnd>limit?lastSavedEnd:limit;
    const selectedDates=new Map();
    const nextMonth=step=>nextVacationMonth(month,step);
    const scoped=()=>current&&generation===window.BusinessContext?.generation&&
      business===String(window.BusinessContext?.slug||state.config?.business||'')&&
      (draftContext?draftContext.allowed(technicianId):editor && technicianEditorCurrent(editor)&&
        document.getElementById(ids.technicianId)?.value===technicianId);
    body.innerHTML=`
      <p data-status role="status" aria-live="polite"></p>
      <button class="button button-outline" type="button" data-reload>${withRoster?'重新載入班表':'重新載入預約參數'}</button>
      ${withParameters?`<form data-parameters class="booking-admin-form" hidden>
        <h4>技師預約參數</h4>
        <div class="technician-early" data-early hidden>
          <label><input name="allowEarly" type="checkbox">允許上班前預約</label>
          <label data-early-input hidden>可提前的分鐘數<input name="earlyBookingMinutes" type="number" min="1" max="180" inputmode="numeric" step="1" required></label>
          <small>提前 1–180 分鐘，不提前到前一天。關閉後從上班時間開始預約。</small>
        </div>
        <p>僅套用這位技師。填 0 表示不留緩衝或不延長下班時間。</p>
        <label data-inherited-buffer hidden><input type="checkbox" name="inheritBuffer"><span></span></label>
        <div class="booking-admin-form-grid">
          <label>預約緩衝時間（分鐘）<input name="bookingBufferMinutes" type="number" min="0" max="120" step="1" inputmode="numeric" required><small>兩筆預約之間可留 0–120 分鐘。</small></label>
          <label>最多超過結束工作時間（分鐘）<input name="maxEndOverrunMinutes" type="number" min="0" max="180" step="1" inputmode="numeric" required><small>服務最晚可於下班後 0–180 分鐘完成。</small></label>
        </div>
        <button type="submit" class="button button-dark">儲存預約參數</button>
      </form>`:''}
      ${editor?.roster?`<div class="technician-grant" data-grant hidden>
        <button type="button" class="button button-outline" data-grant-button>開放臨時改假</button>
        <p data-grant-help></p>
      </div>`:''}
      <form data-schedule class="booking-admin-form hidden" hidden>
        ${draftContext?'<h4>上班時段</h4>':''}
        <div class="booking-admin-form-grid">
          <label>上班開始<input name="workStart" type="time" required></label>
          <label>上班結束<input name="workEnd" type="time" required></label>
        </div>
        <p>結束時間早於開始時間時，會跨到隔天。</p>
        ${draftContext?'<button class="button button-dark" type="submit">預存上班時段</button>':''}
      </form>
      <form data-leave class="booking-admin-form hidden" hidden>
        <h4>${draftContext?'休假日期':'選擇休假日期'}</h4>
        <p>點選日期新增休假，或點已儲存的休假日期取消。可跨月份調整後一次儲存。</p>
        ${draftContext?'':'<label data-no-leave hidden><input type="checkbox" data-confirm-no-leave>沒有休假日</label>'}
        ${vacationCalendarMarkup()}
        <p data-selection aria-live="polite"></p>
        <div class="booking-admin-technician-vacation-toolbar">
          <button class="button button-outline" type="button" data-clear-dates>清除選擇</button>
          ${draftContext?'':'<button class="button button-outline" type="button" data-month-no-leave hidden>確認本月沒有休假日</button>'}

          ${draftContext?'<button class="button button-dark" type="submit" data-save-dates>預存技師休假</button>':''}
          <details data-discard-vacations hidden>
            <summary>撤回所有預存休假</summary>
            <p>正式休假與預存班表不會變更。</p>
            <button class="button button-outline" type="button" data-accept-discard-vacations>確認撤回</button>
          </details>
        </div>
        <p data-draft-vacation-conflict hidden>預存休假日期已過或原休假已變更，請撤回後重新設定。</p>
      </form>
      <ul data-vacations aria-label="已設定的技師休假"></ul>`;
    const find=selector=>body.querySelector(selector);
    const schedule=find('[data-schedule]'),leave=find('[data-leave]'),list=find('[data-vacations]');
    const parameters=find('[data-parameters]'),grant=find('[data-grant]'),grantButton=find('[data-grant-button]');
    const early=find('[data-early]'),earlyInput=parameters?.elements.earlyBookingMinutes;
    const inheritedBuffer=find('[data-inherited-buffer]');
    const usesMerchantBuffer=()=>Boolean(inheritedBuffer&&!inheritedBuffer.hidden&&parameters.elements.inheritBuffer.checked);
    const minuteKeys=['bookingBufferMinutes','maxEndOverrunMinutes'];
    let grantVersion=null,grantOpen=false;
    function earlyMinutes(){
      return early&&!early.hidden&&parameters.elements.allowEarly.checked?earlyInput.valueAsNumber:0;
    }
    function parametersChanged(){
      return Boolean(parameters&&!parameters.hidden&&(
        (!inheritedBuffer.hidden&&!usesMerchantBuffer())||
        earlyMinutes()!==originalSchedule?.earlyBookingMinutes||
        minuteKeys.some(key=>parameters.elements[key].valueAsNumber!==originalSchedule?.[key])));
    }
    function syncControls(){
      if(grantButton)grantButton.disabled=busy||!version||grantOpen||grantVersion===null;
      if(early){
        const visible=!early.hidden&&parameters.elements.allowEarly.checked;
        find('[data-early-input]').hidden=!visible;
        earlyInput.disabled=!visible||busy||!version;
        const buffer=parameters.elements.bookingBufferMinutes;
        buffer.disabled=usesMerchantBuffer()||busy||!version;
        if(usesMerchantBuffer())buffer.value=String(originalSchedule.bookingBufferMinutes);
      }
    }
    const status=find('[data-status]'),reload=find('[data-reload]');
    const calendar=find('[data-calendar]'),prev=find('[data-prev]'),next=find('[data-next]');
    const clearDates=find('[data-clear-dates]'),saveDates=find('[data-save-dates]');
    const discardDates=find('[data-discard-vacations]'),acceptDiscard=find('[data-accept-discard-vacations]');
    const conflictDates=find('[data-draft-vacation-conflict]'),confirmMonth=find('[data-month-no-leave]');
    if(!withRoster) {
      // A parameters-only editor must not expose any other settings, including hidden form values.
      schedule.remove();leave.remove();list.remove();
    }
    function syncCalendar() {
      syncControls();
      if(!withRoster)return;
      const today=todayTaipei(),last=lastVacationDay(today);
      const canSelect=Boolean(version && !busy && month);
      prev.disabled=!canSelect||month.slice(0,7)<=today.slice(0,7);
      next.disabled=!canSelect||month.slice(0,7)>=browseThrough(last).slice(0,7);
      clearDates.disabled=!canSelect||!selectedDates.size;
      if (saveDates) saveDates.disabled=clearDates.disabled;
      const noLeave=find('[data-confirm-no-leave]');
      if (noLeave) {
        const adding=[...selectedDates.values()].some(Boolean);
        if (adding) noLeave.checked=false;
        noLeave.disabled=adding||!canSelect;
      }
      if (confirmMonth) {
        const key=month.slice(0,7), confirmed=noLeaveMonths?.has(key)===true;
        const savedLeave=Boolean(month)&&vacations.some(row=>row.startDate<nextMonth(1)&&row.endDate>=month);
        const shiftDraft=parametersChanged()||schedule.elements.workStart.value!==(originalSchedule?.workStartTime||'')||
          schedule.elements.workEnd.value!==(originalSchedule?.workEndTime||'');
        confirmMonth.hidden=!noLeaveMonths||!profileSetup?.hoursConfigured||key<=today.slice(0,7);
        confirmMonth.disabled=confirmMonth.hidden||!canSelect||selectedDates.size>0||shiftDraft||noLeave?.checked===true||(!confirmed&&savedLeave);
        confirmMonth.textContent=confirmed?'撤回本月無休假確認':'確認本月沒有休假日';
      }
      acceptDiscard.disabled=!version||busy;
      const adding=[...selectedDates.values()].filter(Boolean).length;
      find('[data-selection]').textContent=selectedDates.size
        ? '待新增 '+adding+' 天，待取消 '+(selectedDates.size-adding)+' 天（含其他月份）' : '尚未選擇日期';
      for(const button of calendar.querySelectorAll('button[data-vacation-date]'))
        button.disabled=!canSelect||button.dataset.unavailable==='true';
    }
    function drawCalendar() {
      const today=todayTaipei(),last=lastVacationDay(today);
      const first=firstOfMonth(today);
      if(!month||month<first) month=first;
      if(month>browseThrough(last))month=firstOfMonth(browseThrough(last));
      const limit=nextMonth(1);
      find('[data-month]').textContent=vacationMonthTitle.format(civilDay(month));
      const saved=day=>vacations.some(row=>row.startDate<=day&&day<=row.endDate);
      for(const [day,desired] of selectedDates) if(day<today||(desired&&day>last)||saved(day)===desired) selectedDates.delete(day);
      const focused=drawVacationCells(calendar,month,{today,last,changes:selectedDates,saved});
      drawVacationList(month,limit);
      syncCalendar();
      focused?.focus({preventScroll:true});
    }
    function clear() {
      version='';month='';vacationHorizon='';lastSavedEnd='';vacations=[];noLeaveMonths=null;selectedDates.clear();schedule.reset();schedule.hidden=leave.hidden=true;
      schedule.classList.add('hidden');leave.classList.add('hidden');discardDates.hidden=conflictDates.hidden=true;
      list.replaceChildren();calendar.replaceChildren();
      originalSchedule=null;
      if(parameters){parameters.reset();parameters.hidden=inheritedBuffer.hidden=true;inheritedBuffer.querySelector('span').textContent='';}
      if(grant){grant.hidden=true;grantVersion=null;grantOpen=false;find('[data-grant-help]').textContent='';}
    }
    function draw(reply) {
      if(!reply||!/^[a-f0-9]{64}$/.test(reply.version)||(withRoster&&!Array.isArray(reply.vacations))||
        (draftContext&&reply.pendingActivation!==true))throw Error('無法確認班表資料，請重新載入。');
      version=reply.version;
      originalSchedule=reply.schedule;
      vacationHorizon=/^\d{4}-\d{2}-\d{2}$/.test(reply.vacationHorizon)?reply.vacationHorizon:'';
      parameters?.reset();
      if(early){
        const minutes=originalSchedule?.earlyBookingMinutes;
        early.hidden=!Number.isInteger(minutes)||minutes<0||minutes>180;
        parameters.elements.allowEarly.checked=!early.hidden&&minutes>0;
        earlyInput.value=parameters.elements.allowEarly.checked?String(minutes):'';
      }
      if(parameters){
        parameters.hidden=reply.canEditParameters!==true||early.hidden||!minuteKeys.every(key=>Number.isInteger(originalSchedule?.[key])&&
          originalSchedule[key]>=0&&originalSchedule[key]<=Number(parameters.elements[key].max));
        inheritedBuffer.hidden=parameters.hidden||reply.inheritsBookingBuffer!==true;
        parameters.elements.inheritBuffer.checked=!inheritedBuffer.hidden;
        inheritedBuffer.querySelector('span').textContent=inheritedBuffer.hidden?'':'沿用商家預約緩衝設定（目前 '+originalSchedule.bookingBufferMinutes+' 分鐘）';
        if(!parameters.hidden)for(const key of minuteKeys)parameters.elements[key].value=String(originalSchedule[key]);
        if(parameters.hidden&&!withRoster)throw Error(reply.canEditParameters===true?'這位技師尚未建立班表，請先由有權管理員設定上班時段。':'目前無法編輯這位技師的預約參數，請重新載入。');
      }
      if(!withRoster)return;
      if(grant){
        grant.hidden=typeof reply.canGrantTemporaryEdit!=='boolean';
        grantOpen=reply.temporaryEditOpen===true;
        grantVersion=reply.canGrantTemporaryEdit&&Number.isSafeInteger(reply.temporaryEditVersion)?reply.temporaryEditVersion:null;
        grantButton.textContent=grantOpen?'已開放臨時改假':'開放臨時改假';
        find('[data-grant-help]').textContent=grantOpen?'技師儲存一次休假異動後，即收回開放。'
          :grantVersion===null?'需先綁定已核准的技師帳號，才能開放臨時改假。':'只開放一次，可更改管理端排定的休假。時段、名額與預約限制仍適用。';
      }
      if (!draftContext) {
        state.profileSetupPending=false;
        noLeaveMonths=Array.isArray(reply.noLeaveMonths)?new Set(reply.noLeaveMonths.filter(
          month=>typeof month==='string'&&/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month))):null;
        profileSetup=reply.profileSetup||{hoursConfigured:Boolean(reply.schedule),leaveConfigured:true};
        const noLeave=find('[data-confirm-no-leave]');
        noLeave.checked=false;
        const noLeaveLabel=find('[data-no-leave]');
        noLeaveLabel.hidden=profileSetup.leaveConfigured;
        noLeaveLabel.classList.toggle('hidden',noLeaveLabel.hidden);
      }
      schedule.elements.workStart.value=reply.schedule?.workStartTime||'';
      schedule.elements.workEnd.value=reply.schedule?.workEndTime||'';
      schedule.hidden=false;schedule.classList.remove('hidden');
      leave.hidden=false;leave.classList.remove('hidden');
      discardDates.hidden=!(draftContext&&reply.hasVacationDraft);if(discardDates.hidden)discardDates.open=false;
      conflictDates.hidden=!(draftContext&&reply.vacationDraftConflict);
      vacations=reply.vacations.filter(row=>typeof row?.id==='string'&&
        /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(row.startDate||'')&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(row.endDate||''));
      lastSavedEnd=vacations.reduce((end,row)=>row.endDate>end?row.endDate:end,'');
      drawCalendar();
    }
    function drawVacationList(first,limit) {
      list.replaceChildren();
      for(const row of vacations){
        if(row.endDate<first||row.startDate>=limit)continue;
        const li=document.createElement('li');const dates=row.startDate===row.endDate?row.startDate:row.startDate+' ～ '+row.endDate;
        li.textContent=dates;list.append(li);
      }
      if(!list.childElementCount){
        const li=document.createElement('li');li.textContent='本月沒有已設定的技師休假。';list.append(li);
      }
    }
    async function change(action,fields={},success='') {
      if(busy||!scoped()||(action!=='get'&&(!version||state.savingTechnician)))return;
      if(action==='parameters.save'&&(!parameters||parameters.hidden||!withParameters))return;
      if(action==='vacation.grant'&&(!grant||grant.hidden||grantOpen||grantVersion===null))return;
      if(!withRoster&&action!=='get'&&action!=='parameters.save')return;
      // A separate parameter save must preserve this technician's own unsaved roster draft.
      const keepRoster=action==='parameters.save' && withRoster && state.stagedAvailability?.({validate:false})?.changed;
      const draft=keepRoster?[...schedule.querySelectorAll('input'),find('[data-confirm-no-leave]')]
        .map(field=>({field,value:field.value,checked:field.checked})):[];
      busy=true;status.textContent=action==='get'?'正在載入技師設定…':'正在儲存技師設定…';
      for(const el of body.querySelectorAll('button,input'))el.disabled=true;
      try{
        const data=await request('platform.technician.availability.'+action,{technicianId,...fields,...(action==='get'?{}:{expectedVersion:version})});
        if(!scoped())return;
        if(action==='vacation.save'||action==='vacation.discard-draft'||action==='get')selectedDates.clear();
        if(data?.technicianId&&data.technicianId!==technicianId)throw Error('技師已變更，請重新載入。');
        draw(data);
        for(const {field,value,checked} of draft){field.value=value;field.checked=checked;}
        if(action==='parameters.save'){
          const keptMerchantBuffer=!Object.hasOwn(fields,'bookingBufferMinutes');
          if(Object.keys(fields).some(key=>fields[key]!==data.schedule?.[key])||keptMerchantBuffer!==(data.inheritsBookingBuffer===true))
            throw Error('未能確認新的預約參數，請重新載入。');
        }
        if(action==='vacation.grant'&&!grantOpen)throw Error('未能確認開放狀態，請重新載入。');
        status.textContent=data.pendingActivation&&action==='schedule.save'?'已預存上班時段，開通後才生效。':
          data.pendingActivation&&action==='vacation.save'?'已預存技師休假，開通後才生效。':success;
        if(action!=='get'&&!data.pendingActivation){
          window.dispatchEvent(new Event('member-admin:booking-calendar-opened'));
          window.dispatchEvent(new Event('member-admin:technician-calendar-opened'));
        }
      }catch(error){
        if(!scoped())return;
        if(['BUSINESS_FORBIDDEN','AUTH_REQUIRED','AUTH_INVALID','TECHNICIAN_UNAVAILABLE','TECHNICIAN_NOT_FOUND','PERMISSION_DENIED'].includes(error?.code))clear();
        if(error?.code==='PLATFORM_CONFLICT')version='';
        status.textContent=error?.code==='TECHNICIAN_SCHEDULE_REQUIRED'?'這位技師尚未建立班表，請先由有權管理員設定上班時段。':
          error?.code==='PLATFORM_CONFLICT'?'班表已更新，請重新載入再修改。':error?.message||'目前無法完成班表操作。';
      }finally{if(scoped()){
        busy=false;
        for(const el of body.querySelectorAll('button,input'))el.disabled=el!==reload&&!version;
        syncCalendar();
      }}
    }
    // The technician may have used a grant or edited the same parameters while we were away.
    // Never replace an unsaved schedule or booking parameter on return.
    function resumeEditor(){
      if(document.hidden||!panel.open||!version||busy||state.savingTechnician||!scoped())return;
      if(!grantOpen&&(!parameters||parameters.hidden))return;
      if(parametersChanged()||state.stagedAvailability?.({validate:false})?.changed)return;
      void change('get');
    }
    if(!draftContext)document.addEventListener('visibilitychange',resumeEditor);
    panel.ontoggle=()=>{if(panel.open&&!version)void change('get');};
    reload.onclick=()=>void change('get');
    if(early)parameters.elements.allowEarly.addEventListener('change',syncCalendar);
    if(parameters){
      parameters.addEventListener('input',syncCalendar);
      parameters.onsubmit=event=>{
        event.preventDefault();
        if(!scoped()||parameters.hidden||busy||!parameters.reportValidity())return;
        if(!parametersChanged()){status.textContent='預約參數未變更。';return;}
        const fields={maxEndOverrunMinutes:parameters.elements.maxEndOverrunMinutes.valueAsNumber};
        if(!usesMerchantBuffer())fields.bookingBufferMinutes=parameters.elements.bookingBufferMinutes.valueAsNumber;
        void change('parameters.save',{...fields,earlyBookingMinutes:earlyMinutes()},'已儲存預約參數。');
      };
    }
    if(grantButton)grantButton.onclick=()=>{
      if(grantButton.disabled||grant.hidden||!scoped()||busy)return;
      if(state.stagedAvailability?.({validate:false})?.changed||parametersChanged()){
        status.textContent='請先儲存技師設定異動。';return;
      }
      void change('vacation.grant',{temporaryEditVersion:grantVersion},'已開放一次臨時改假。');
    };
    schedule.onsubmit=event=>{
      event.preventDefault();
      if (draftContext) void change('schedule.save',{workStartTime:schedule.elements.workStart.value,workEndTime:schedule.elements.workEnd.value},'已儲存上班時段。');
      else document.getElementById(ids.technicianForm)?.requestSubmit();
    };
    prev.onclick=()=>{if(!prev.disabled&&scoped()){month=nextMonth(-1);drawCalendar();}};
    next.onclick=()=>{if(!next.disabled&&scoped()){month=nextMonth(1);drawCalendar();}};
    calendar.onclick=event=>{
      const button=event.target.closest('button[data-vacation-date]');
      if(!button||button.disabled||busy||!scoped())return;
      const day=button.dataset.vacationDate;
      if(selectedDates.has(day))selectedDates.delete(day);
      else if(selectedDates.size<maxVacationDates)selectedDates.set(day,button.dataset.saved!=='true');
      else{status.textContent='每次最多儲存 '+maxVacationDates+' 天，可先儲存這批日期。';return;}
      drawCalendar();
    };
    clearDates.onclick=()=>{if(!clearDates.disabled&&scoped()){selectedDates.clear();drawCalendar();}};
    acceptDiscard.onclick=()=>{
      if(draftContext&&!acceptDiscard.disabled&&scoped())
        void change('vacation.discard-draft',{},'已撤回預存休假，正式休假未變更。');
    };
    if(confirmMonth&&withRoster) {
      schedule.addEventListener('input',syncCalendar);
      find('[data-confirm-no-leave]').addEventListener('change',syncCalendar);
      confirmMonth.onclick=()=>{
        if(confirmMonth.disabled||confirmMonth.hidden||!scoped()) return;
        const key=month.slice(0,7), confirmed=!noLeaveMonths.has(key);
        void change('vacation.month-confirm',{month:key,confirmed},
          confirmed?'已確認 '+key+' 沒有休假日。':'已撤回 '+key+' 無休假確認。');
      };
    }
    leave.onsubmit=event=>{
      event.preventDefault();
      if (!draftContext) { document.getElementById(ids.technicianForm)?.requestSubmit(); return; }
      if(saveDates.disabled)return;
      const changes=[...selectedDates].sort(([a],[b])=>a.localeCompare(b));
      const addDates=changes.filter(([,desired])=>desired).map(([day])=>day);
      const removeDates=changes.filter(([,desired])=>!desired).map(([day])=>day);
      void change('vacation.save',{addDates,removeDates},'已儲存 '+changes.length+' 天技師休假異動。');
    };
    if (!draftContext&&withRoster) state.stagedAvailability=({validate=true}={})=>{
      if (!version||busy||!profileSetup||!scoped()) return {error:'請先載入這位技師的上班時間與休假。',field:reload};
      const start=schedule.elements.workStart,end=schedule.elements.workEnd,noLeave=find('[data-confirm-no-leave]');
      const changedHours=start.value!==(originalSchedule?.workStartTime||'')||end.value!==(originalSchedule?.workEndTime||'');
      const changed=Boolean(changedHours||selectedDates.size||noLeave.checked);
      if(!validate)return {changed};
      if(parametersChanged()){
        panel.open=true;
        return {error:'請先儲存預約參數。',field:parameters.querySelector('button')};
      }
      if(!changed && profileSetup.hoursConfigured && profileSetup.leaveConfigured)return {changed};
      const dates=[...selectedDates].sort(([a],[b])=>a.localeCompare(b));
      const vacationDates=dates.filter(([,add])=>add).map(([day])=>day);
      const removeVacationDates=dates.filter(([,add])=>!add).map(([day])=>day);
      if(!start.value||!end.value||start.value===end.value){
        panel.open=true;
        return {error:'請設定上班時間，開始與結束必須不同。',field:start.value?end:start};
      }
      if(!profileSetup.leaveConfigured&&!vacationDates.length&&!noLeave.checked){
        panel.open=true;
        return {error:'請設定休假日，或選擇「沒有休假日」。',field:noLeave};
      }
      return {changed,input:{workStartTime:start.value,workEndTime:end.value,vacationDates,
        ...(removeVacationDates.length?{removeVacationDates}:{}),expectedVersion:version}};
    };
    state.stopAvailability=()=>{
      if (!draftContext) {
        document.removeEventListener('visibilitychange',resumeEditor);
        state.profileSetupPending=false;
        state.stagedAvailability=null;
      }
      current=false;panel.ontoggle=null;panel.open=false;panel.hidden=true;panel.classList.add('hidden');
      if (!draftContext) panel.querySelector('summary').textContent='上班時段與休假';
      body.replaceChildren();state.stopAvailability=null;
    };
    if (!draftContext) void change('get');
  }

  function enterTechnicianEditorPage() {
    const narrow = window.matchMedia?.('(max-width: 640px), (pointer: coarse) and (max-width: 1024px)');
    if (!narrow) return;
    const root = document.documentElement;
    let previousScroll = null;
    const scrollTo = (left, top) => window.scrollTo({left, top, behavior:'instant'});
    const leave = () => {
      if (!previousScroll) return;
      const [left, top] = previousScroll;
      previousScroll = null;
      root.classList.remove('technician-editor-page');
      scrollTo(left, top);
    };
    const update = () => {
      if (!narrow.matches) return leave();
      if (previousScroll) return;
      previousScroll = [window.scrollX, window.scrollY];
      // Let the browser reveal focused fields in the document flow. Tracking
      // visualViewport here adds a second pan on top of the native keyboard pan.
      root.classList.add('technician-editor-page');
      scrollTo(0, 0);
    };
    narrow.addEventListener?.('change', update);
    update();
    state.stopTechnicianEditorPage = () => {
      narrow.removeEventListener?.('change', update);
      leave();
      state.stopTechnicianEditorPage = null;
    };
  }

  function showTechnicianModal(opener) {
    const modal = document.getElementById(ids.technicianModal);
    if (!modal) return;
    clearTechnicianModalMessage();
    state.technicianOpener = opener;
    state.stopTechnicianEditorPage?.();
    modal.dataset.rootTechnicianDraft=String(Boolean(state.draftRosterContext));
    window.BusinessWorkspace?.syncBookingDialogAccess?.();
    modal.classList.remove('hidden');
    modal.querySelector('.booking-admin-technician-editor-scroll').scrollTop = 0;
    enterTechnicianEditorPage();
    // Focus a non-editable control. Let tapping an input open the native keyboard.
    document.getElementById(ids.technicianModalClose)?.focus({preventScroll:true});
  }

  function clearRevokedTechnicianData() {
    state.data = null;
    state.applicants = [];
    state.applicantsScope = '';
    state.assignmentAttempt = null;
    state.refreshAfterProvision = false;
    state.serviceCatalogRevision += 1;
    state.serviceCatalog = [];
    document.getElementById(ids.technicianForm)?.reset();
    renderLinkedTechnician();
    renderTechnicianServiceChoices([]);
    renderPrimaryOptions();
    renderTechnicians();
    closeTechnicianModal(true);
  }

  document.addEventListener('business-access-revoked', event => {
    if (event.target.id === ids.technicianModal) clearRevokedTechnicianData();
  });

  function closeTechnicianModal(force = false) {
    if (!force && (state.savingTechnician || state.lifecycleBusy)) return;
    const modal = document.getElementById(ids.technicianModal);
    const restoreFocus = !force && modal?.contains(document.activeElement);
    const opener = state.technicianOpener;
    state.technicianOpener = null;
    if(modal?.contains(document.activeElement)&&document.activeElement.matches('input:not([type="checkbox"]),textarea'))
      document.activeElement.blur();
    state.stopAvailability?.();
    modal?.classList.add('hidden');
    if(modal)delete modal.dataset.rootTechnicianDraft;
    state.draftRosterContext=null;
    state.technicianEditor=null;
    state.stopTechnicianEditorPage?.();
    clearTechnicianModalMessage();
    if (restoreFocus && opener?.isConnected && opener.getClientRects().length) opener.focus({preventScroll:true});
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
    return (Number(a?.sortOrder) || 0) - (Number(b?.sortOrder) || 0)
      || (Number(a?.pendingOrdinal) || 0) - (Number(b?.pendingOrdinal) || 0)
      || String(a?.name || '').localeCompare(String(b?.name || ''), 'zh-Hant-TW');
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
