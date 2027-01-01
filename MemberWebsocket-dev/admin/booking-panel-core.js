(() => {
  'use strict';

  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';
  const PRIMARY_TAB_IDS = ['membersTab', 'cardsTab', 'eventsTab', 'calendarTab', 'clientPageTitleTab', 'technicianTab', 'lineSettingsTab', 'testModeTab'];
  const PRIMARY_PANEL_IDS = ['membersPanel', 'cardsPanel', 'eventsPanel', 'calendarPanel', 'clientPageTitleShortcut', 'technicianPanel', 'lineSettingsPanel', 'testModePanel'];
  const canEditServiceCatalog=()=>window.BusinessWorkspace?.canEditServiceCatalog?.()!==false;
  const canConfigureBooking=()=>window.BusinessWorkspace?.canConfigure?.('booking') ?? (window.BusinessWorkspace?.allows('booking')!==false);
  const rootPendingQueueAllowed=()=>Boolean(window.NativeAdminWorkbench)&&window.BusinessWorkspace?.allows('booking')===true;
  const parkedBooking=()=>Boolean(window.NativeAdminWorkbench)&&window.BusinessWorkspace?.allows('booking')===false&&canConfigureBooking();
  const NO_SHOW_EARLY_REASON = '超過預約時間後才能標記爽約。';
  const ROOT_STATUS_FILTERS = new Set(['confirmed','completed','no_show','all']);
  const STATUS_LABELS = { pending: '待確認', confirmed: '已確認', completed: '服務已完成', rejected: '未通過', cancelled: '已取消', no_show: '爽約' };
  const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];
  const state = {
    config: null,
    booking: { settings: {}, bookings: [], groups: {}, technicians: [], primaryTechnicianId: '', frontdeskConflictPolicy: {}, rejectionSettings: null },
    catalog: { serviceTypes: [], services: [], pointCards: [] },
    typeOrderDraftIds: null,
    typeOrderBaseRows: null,
    filter: new URLSearchParams(window.location.search).has('bookingId') ? 'all' : 'pending',
    subtab: window.NativeAdminWorkbench ? 'settings' : 'queue',
    technicianSubtab: 'technicians',
    catalogRevision: 0,
    acceptedCatalogRevision: 0,
    pendingCancelRevision: 0,
    rootQueueRead: null,
    rootQueueGeneration: 0,
    snapshotCorrectionNavigationEpoch: 0,
    rootStatusRead: null,
    rootStatusResult: null,
    rootStatusSyncSignal: null,
    rootStatusSyncQueued: false,
    rootEditRead: null,
    rootEditDay: null,
    rootEditSelectedDate: '',
    queueMode: 'standard',
    selected: new Set(),
    loading: false,
    refreshQueued: false,
    refreshQueuedShowSuccess: false,
    busy: false,
    realtimeListening: false,
    realtimeTimer: null,
    badgeLoading: false,
    badgeQueued: false,
    badgeStartPromise: null,
    previousPointsGrant: null,
    unreadCount: 0,
    pendingCount: 0,
    accessiblePendingCount: 0,
    latestNotificationId: 0,
    bookingRenderSignatures: new Map(),
    noShowReviewTimer: 0,
    settingsBaseline: null,
    settingsDraftVersion: '',
    settingsDirty: false,
    messagesDirty: false,
    messagesBaseline: null,
    messagesDraftVersion: '',
    messagesSaving: false,
  };
  const snapshotModeAllowed=()=>window.NativeAdminWorkbench
    ? window.BusinessWorkspace?.allows?.('booking')===true
      && ['points','events','calendar'].some(feature=>window.BusinessWorkspace?.allows?.(feature)===true)
    : ['points','events','calendar'].some(feature=>window.BusinessWorkspace?.allows?.(feature)!==false);
  const canConfigureSnapshot=()=>snapshotModeAllowed()||Boolean(window.NativeAdminWorkbench&&canConfigureBooking());
  const SETTINGS_INPUT_IDS = ['bookingAdminStartTime','bookingAdminEndTime','bookingAdminSlotInterval','bookingAdminAdvanceDays','bookingAdminMaxAdvanceDays','bookingAdminMaxAdvanceMonths','bookingAdminPendingBookingLimit','bookingAdminPhoneNumber','bookingAdminStoreServiceName','bookingAdminStoreServiceMinutes','bookingAdminAppendFrontdeskCopyLink','bookingAdminAllowMemberBookingEdit','bookingAdminReceiptReviewEnabled','bookingAdminSnapshotLocationRequired'];
  const MESSAGE_INPUT_IDS = ['bookingAdminNotice','bookingAdminOnsiteEditMessage','bookingAdminPendingMessage','bookingAdminReminderMessage'];
  const els = {};
  let phoneRequiredGuard, phoneMissingFields;

  function mount() {
    const nav = document.querySelector('#adminView .surface-nav');
    const adminView = document.getElementById('adminView');
    if (!nav || !adminView || document.getElementById('bookingTab')) return;

    const tab = document.createElement('button');
    tab.id = 'bookingTab';
    tab.className = 'surface-tab';
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'false');
    tab.setAttribute('aria-controls', 'bookingPanel');
    tab.textContent = '預約';
    const badge = document.createElement('span');
    badge.className = 'booking-nav-count';
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = true;
    tab.appendChild(badge);
    // Booking mounts asynchronously between member activities and the technician tab.
    const technicianTab = document.getElementById('technicianTab');
    const lineSettingsTab = document.getElementById('lineSettingsTab');
    const testModeTab = document.getElementById('testModeTab');
    const anchor = [technicianTab, lineSettingsTab, testModeTab].find(node => node?.parentElement === nav);
    if (anchor) nav.insertBefore(tab, anchor);
    else nav.appendChild(tab);

    const panel = document.createElement('section');
    panel.id = 'bookingPanel';
    panel.className = 'panel hidden';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'bookingTab');
    panel.innerHTML = `
      <div class="panel-heading booking-admin-heading">
        <div><p class="kicker">Booking operations</p><h2>預約管理</h2><p>${window.NativeAdminWorkbench ? '設定此商家的預約規則、通知文字及爽約限制。' : '管理用戶預約、預約共用設定、訊息設定與爽約限制。'}</p></div>
        <div class="heading-actions"><span id="bookingAdminSyncStatus" class="sync-status">尚未同步</span></div>
      </div>

      <p id="closedBookingSettingsNotice" class="form-message" hidden>預約尚未開通。這裡可先儲存共用設定及訊息。會員仍無法預約，預約通知不會提前發送。</p>
      <section class="booking-admin-stats" aria-label="預約概況">
        <div><span>預約項目</span><strong id="bookingAdminServiceCount">0</strong><small>目前可管理項目</small></div>
        <div data-booking-customer-count><span>一般待確認</span><strong id="bookingAdminPendingCount">0</strong><small>會員正常預約流程</small></div>
        <div id="bookingAdminAccessibleStat" data-booking-customer-count><span>快照待審核</span><strong id="bookingAdminAccessiblePendingCount">0</strong><small>收據補登審核</small></div>
        <div data-booking-customer-count><span>已確認</span><strong id="bookingAdminConfirmedCount">0</strong><small>已確認的一般預約</small></div>
      </section>

      <section id="bookingOverviewCalendarWorkspace" class="admin-calendar" aria-labelledby="bookingOverviewCalendarMonthTitle">
        <div class="admin-calendar-toolbar">
          <button id="bookingOverviewCalendarPreviousMonthButton" class="admin-calendar-month-button" type="button" aria-label="預約日曆上一個月">‹</button>
          <div><h3 id="bookingOverviewCalendarMonthTitle">預約日曆</h3><p id="bookingOverviewCalendarSummary" class="booking-calendar-summary">顯示預約與活動專屬技師休假。</p><button id="bookingOverviewCalendarTodayButton" class="text-button admin-calendar-today-button" type="button">回到本月</button></div>
          <button id="bookingOverviewCalendarNextMonthButton" class="admin-calendar-month-button" type="button" aria-label="預約日曆下一個月">›</button>
        </div>
        <div class="admin-calendar-weekdays" aria-hidden="true"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
        <div id="bookingOverviewCalendarGrid" class="admin-calendar-grid" aria-live="polite" aria-label="預約專屬日曆"></div>
      </section>

      <section id="calendarLegacyClosures" aria-labelledby="calendarLegacyClosuresTitle" hidden>
        <h3 id="calendarLegacyClosuresTitle">解除既有休假限制</h3>
        <p>僅列出仍生效的舊商家休假，無法新增或編輯。解除後將封存原紀錄，預約仍依技師班表與其他規則判斷。</p>
        <ul id="calendarLegacyClosureList"></ul>
        <p id="calendarLegacyClosureStatus" role="status"></p>
      </section>

      <nav id="bookingAdminSubtabs" class="booking-admin-filter booking-admin-subtabs" role="tablist" aria-label="預約管理分類">
        <button id="bookingAdminSettingsSubtab" class="booking-admin-filter-button" type="button" role="tab" aria-selected="false" aria-controls="bookingAdminSettingsPanel">預約共用設定</button>
        <button id="bookingAdminMessagesSubtab" class="booking-admin-filter-button" type="button" role="tab" aria-selected="false" aria-controls="bookingAdminMessagesPanel">訊息設定</button>
        <button id="bookingAdminRiskSubtab" class="booking-admin-filter-button" type="button" role="tab" aria-selected="false" aria-controls="bookingAdminRiskPanel">爽約與預約限制</button>
        <button id="bookingAdminQueueSubtab" class="booking-admin-filter-button" type="button" role="tab" aria-selected="false" aria-controls="bookingAdminQueuePanel">用戶預約<span id="bookingAdminQueueSubtabCount"></span></button>
      </nav>

      <div class="booking-admin-subtab-panels">
        <section id="bookingAdminSettingsPanel" class="booking-admin-card booking-admin-settings-panel hidden" role="tabpanel" aria-labelledby="bookingAdminSettingsSubtab">
          <div class="booking-admin-section-heading"><div><p class="kicker">Booking settings</p><h3 id="bookingAdminHoursTitle">預約共用設定</h3><p>集中設定時段切分、可預約日期範圍與服務規則。</p></div></div>
          <form id="bookingAdminSettingsForm" class="booking-admin-form booking-admin-settings-form" novalidate>
            <div class="booking-admin-settings-layout">
              <section class="booking-admin-settings-block booking-admin-settings-hours" aria-labelledby="bookingAdminWorkingHoursHeading">
                <div class="booking-admin-settings-block-heading">
                  <div><span class="booking-admin-settings-eyebrow">營業時段</span><h4 id="bookingAdminWorkingHoursHeading">可預約時段</h4></div>
                  <span id="bookingAdminHoursSourceBadge" class="booking-admin-settings-badge">每日共用</span>
                </div>
                <div class="booking-admin-form-grid booking-admin-global-settings-grid booking-admin-time-grid">
                  <label class="booking-admin-settings-field" data-legacy-booking-hours><span>開始工作時間</span><input id="bookingAdminStartTime" type="time" step="300" value="09:00" required><small>會員端可選擇的第一個開始時段。</small></label>
                  <label class="booking-admin-settings-field" data-legacy-booking-hours><span>結束工作時間</span><input id="bookingAdminEndTime" type="time" step="300" value="17:00" required><small>早於開始時間代表隔日結束，例如 14:00–02:00。</small></label>
                  <label class="booking-admin-settings-field"><span>時段切分間隔</span><div class="booking-admin-number-field"><input id="bookingAdminSlotInterval" type="number" min="5" max="120" step="5" value="30" required><span aria-hidden="true">分鐘</span></div><small>可設 5–120 分鐘，服務長度仍依各項目計算。</small></label>
                </div>
                <p id="bookingAdminHoursPreview" class="booking-admin-hours-preview" role="status" aria-live="polite"></p>
              </section>

              <section class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminAdvanceRuleHeading">
                <div class="booking-admin-settings-block-heading">
                  <div><span class="booking-admin-settings-eyebrow">預約限制</span><h4 id="bookingAdminAdvanceRuleHeading">提前預約</h4></div>
                </div>
                <label class="booking-admin-settings-field">
                  <span>需要提前幾天預約</span>
                  <div class="booking-admin-number-field"><input id="bookingAdminAdvanceDays" type="number" min="0" max="365" step="1" value="0" required><span aria-hidden="true">天</span></div>
                  <small>設定 0 天時，可預約今天尚未經過的開始時段。</small>
                </label>
                <label class="booking-admin-settings-field">
                  <span>最多可預約幾天內</span>
                  <div class="booking-admin-number-field"><input id="bookingAdminMaxAdvanceDays" type="number" min="0" max="365" step="1" value="0" required><span aria-hidden="true">天</span></div>
                  <small>例如 20 代表最遠可預約今天起 20 天內；設定 0 代表不限制最遠日期。</small>
                </label>
                <label class="booking-admin-settings-field">
                  <span>最多可預約到第幾個月</span>
                  <div class="booking-admin-number-field"><input id="bookingAdminMaxAdvanceMonths" type="number" min="0" max="12" step="1" inputmode="numeric" placeholder="不限"><span aria-hidden="true">月</span></div>
                  <small>0 代表本月底，1 代表下個月月底；留空不限制月份。與可預約天數相比，以較早的日期為準。</small>
                </label>
              </section>

              <section class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminPendingBookingHeading">
                <div class="booking-admin-settings-block-heading"><div><span class="booking-admin-settings-eyebrow">預約限制</span><h4 id="bookingAdminPendingBookingHeading">待確認申請</h4></div></div>
                <label class="booking-admin-settings-field">
                  <span>每位用戶待確認預約上限</span>
                  <div class="booking-admin-number-field"><input id="bookingAdminPendingBookingLimit" type="number" min="0" max="100" step="1" value="0" inputmode="numeric" aria-describedby="bookingAdminPendingBookingHint" required><span aria-hidden="true">筆</span></div>
                  <small id="bookingAdminPendingBookingHint">0 代表不限制。達到上限後，須等管理員或櫃檯確認、拒絕，或預約取消生效，才能再次申請。多人預約算一筆。</small>
                </label>
              </section>

              <section class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminPhoneBookingHeading">
                <div class="booking-admin-settings-block-heading"><div><span class="booking-admin-settings-eyebrow">電話預約</span><h4 id="bookingAdminPhoneBookingHeading">可預約範圍內開放</h4></div></div>
                <label class="booking-admin-settings-field"><span>店家電話（選填）</span><input id="bookingAdminPhoneNumber" type="tel" inputmode="tel" maxlength="25" autocomplete="tel" placeholder="例如 06-1234567 或 +886-6-1234567"><small>設定後，只有在商家可預約日期範圍內且非休假日，用戶才能撥打店家電話預約；超出提前天數或最遠日期限制則不顯示。留空即停用；電話洽詢不會自動建立預約紀錄。</small></label>
              </section>

              <section class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminStoreServiceHeading">
                <div class="booking-admin-settings-block-heading">
                  <div><span class="booking-admin-settings-eyebrow">共同服務時間</span><h4 id="bookingAdminStoreServiceHeading">店內服務</h4></div>
                  <span class="booking-admin-settings-badge">每位預約套用</span>
                </div>
                <label class="booking-admin-settings-field">
                  <span id="bookingAdminStoreServiceNameLabel">店內服務名稱</span>
                  <input id="bookingAdminStoreServiceName" type="text" maxlength="120" placeholder="店內服務" aria-labelledby="bookingAdminStoreServiceNameLabel" aria-describedby="bookingAdminStoreServiceNameHint">
                  <small id="bookingAdminStoreServiceNameHint">最多 60 字，留白使用「店內服務」。改名不影響時間或已成立預約的紀錄。</small>
                </label>
                <label class="booking-admin-settings-field">
                  <span>店內服務分鐘</span>
                  <div class="booking-admin-number-field"><input id="bookingAdminStoreServiceMinutes" type="number" min="1" max="720" step="1" value="10" required><span aria-hidden="true">分鐘</span></div>
                  <small>每位預約人的項目時間會再加上此分鐘數；只影響之後新增或修改的預約，既有預約保留原始快照。</small>
                </label>
              </section>

              <section class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminMemberOptionsHeading">
                <div class="booking-admin-settings-block-heading"><h4 id="bookingAdminMemberOptionsHeading">會員預約</h4></div>
                <label class="booking-admin-toggle"><input id="bookingAdminAllowMemberBookingEdit" type="checkbox"><span><strong>允許會員自行修改預約</strong><small>開啟後，會員可在原有時限內修改符合條件的預約。取消預約規則維持不變。</small></span></label>
                <label class="booking-admin-toggle"><input id="bookingAdminReceiptReviewEnabled" type="checkbox"><span><strong>需要拍攝收據送出審核</strong><small>關閉後，一般預約由管理人員確認完成。快照預約與已送審的收據仍照原流程處理。</small></span></label>
              </section>

              <section id="bookingAdminFrontdeskCopySetting" class="booking-admin-settings-block booking-admin-settings-rule hidden" hidden aria-labelledby="bookingAdminFrontdeskCopyHeading">
                <div class="booking-admin-settings-block-heading"><h4 id="bookingAdminFrontdeskCopyHeading">複製預約資料</h4></div>
                <label class="booking-admin-toggle"><input id="bookingAdminAppendFrontdeskCopyLink" type="checkbox" disabled><span><strong>附上櫃檯入口網址</strong><small>勾選後，複製的預約資料尾端會附上目前商家可使用的櫃檯入口；未設定有效入口時不附上。</small></span></label>
              </section>

              <section id="bookingAdminSnapshotSettings" class="booking-admin-settings-block booking-admin-settings-rule" aria-labelledby="bookingAdminSnapshotHeading">
                <div class="booking-admin-settings-block-heading"><h4 id="bookingAdminSnapshotHeading">快照模式</h4></div>
                <p id="bookingAdminSnapshotPreactivation" class="field-help" hidden>可預先儲存定位設定，等開通預約及任一支援快照的功能後才套用。</p>
                <label class="booking-admin-toggle"><input id="bookingAdminSnapshotLocationRequired" type="checkbox"><span><strong>快照前必須取得定位</strong><small>啟用後，會員拍攝及送出快照前必須位於下方任一指定地點的範圍內；請先新增至少一個地點。一般預約與票券的獨立定位規則不受影響。</small></span></label><div id="bookingAdminSnapshotLocationControls" class="coupon-location-controls hidden"><div class="coupon-map-search"><label for="bookingAdminSnapshotAddressSearch">地址搜尋</label><div><input id="bookingAdminSnapshotAddressSearch" type="search" maxlength="240" autocomplete="street-address" placeholder="輸入地址或地標，例如：台南火車站"><button id="bookingAdminSnapshotAddressSearchButton" type="button" class="button button-outline">搜尋地址</button><button id="bookingAdminSnapshotUseCurrentLocationButton" type="button" class="button button-outline">使用目前 GPS 選點</button></div><div id="bookingAdminSnapshotAddressResults" class="coupon-map-results" aria-live="polite"></div></div><div id="bookingAdminSnapshotLocationMap" class="coupon-location-map" role="region" aria-label="使用地點地圖，點選可選擇候選位置"></div><p id="bookingAdminSnapshotMapStatus" class="field-help" aria-live="polite">先用地址搜尋、目前 GPS 或地圖點選位置；找不到精確地址時會自動顯示附近／近似候選，再確認地點與半徑範圍後新增。</p><section id="bookingAdminSnapshotLocationDraft" class="coupon-location-draft hidden" aria-label="待確認使用地點"><div class="coupon-location-draft-heading"><div><strong>待確認位置</strong><small>地圖圓圈即快照半徑範圍，可拖曳地圖標記微調位置。</small></div><span>尚未加入</span></div><div class="coupon-location-draft-fields"><label>地點名稱<input id="bookingAdminSnapshotLocationDraftName" type="text" maxlength="100" placeholder="例如：台南門市"></label><label>快照半徑（公尺）<input id="bookingAdminSnapshotLocationDraftRadius" type="number" min="50" max="2000" step="10" value="100"></label></div><div class="coupon-location-draft-actions"><button id="clearBookingAdminSnapshotLocationDraftButton" class="button button-outline" type="button">取消選點</button><button id="addBookingAdminSnapshotLocationButton" class="button button-dark" type="button">＋ 新增地點</button></div></section><div class="coupon-location-heading"><strong>允許快照地點</strong><span id="bookingAdminSnapshotLocationCount">0 / 20 個使用地點</span></div><div id="bookingAdminSnapshotLocationRows" class="coupon-location-rows"></div><p class="field-help">符合任一地點的快照半徑即可使用。座標只在背景保存供快照判斷，不在管理介面顯示。地圖與地址搜尋資料由 OpenStreetMap 提供。</p></div>
              </section>

            </div>
            <div id="bookingAdminSettingsMessage" class="form-message hidden" role="status" aria-live="polite"></div>
            <div class="booking-admin-settings-actions">
              <p><strong id="bookingAdminSettingsActivationHint">儲存後立即套用</strong><span>這些設定會套用到所有預約項目，不需逐項調整。</span><span id="bookingAdminDraftStatus" class="booking-admin-settings-draft-status" role="status" aria-live="polite">設定載入中…</span></p>
              <div class="booking-admin-settings-action-buttons">
                <button id="bookingAdminDiscardSettingsButton" class="button button-outline" type="button" disabled>還原未儲存變更</button>
                <button id="bookingAdminSaveSettingsButton" class="button button-dark" type="submit">儲存預約與票券設定</button>
              </div>
            </div>
          </form>
        </section>


        <section id="bookingAdminMessagesPanel" class="booking-admin-card booking-admin-settings-panel booking-admin-messages-panel hidden" role="tabpanel" aria-labelledby="bookingAdminMessagesSubtab">
          <div class="booking-admin-section-heading"><div><p class="kicker">Message settings</p><h3>訊息設定</h3><p>依照會員看到訊息的位置，分別設定預約頁說明與 LINE 通知內容。四項訊息會在按下「儲存所有訊息」後一起更新。</p></div></div>
          <div class="booking-admin-messages-help" role="note" aria-label="設定前須知">
            <div><strong>編輯與儲存</strong><span>先調整下方文字，可隨時還原尚未儲存的變更；只有儲存成功才會套用。</span></div>
            <div><strong>顯示與發送</strong><span>會員端文字只在指定畫面顯示；LINE 通知依現有預約事件與提醒排程發送，不會因儲存設定立即群發。</span></div>
            <div><strong>其他通知</strong><span>拒絕預約原因請到「櫃檯設定 → 拒絕預約設定」修改；LINE 通道與收件權限維持原設定。</span></div>
          </div>
          <form id="bookingAdminMessagesForm" class="booking-admin-form booking-admin-settings-form" novalidate>
            <div class="booking-admin-messages-layout">
              <section class="booking-admin-messages-group" aria-labelledby="bookingAdminMessagesAudienceHeading">
                <div class="booking-admin-messages-group-heading">
                  <span class="booking-admin-messages-step" aria-hidden="true">01</span>
                  <div><h4 id="bookingAdminMessagesAudienceHeading">會員端顯示訊息</h4><p>顯示在會員操作預約的網頁，不會因為修改這兩項文字而額外發送 LINE。</p></div>
                </div>
                <div class="booking-admin-messages-card-grid">
                  <section class="booking-admin-settings-block booking-admin-settings-notice" aria-labelledby="bookingAdminNoticeHeading">
                    <div class="booking-admin-settings-block-heading">
                      <div><span class="booking-admin-settings-eyebrow">會員預約頁</span><h4 id="bookingAdminNoticeHeading">預約說明</h4></div>
                      <span class="booking-admin-settings-badge">所有項目共用</span>
                    </div>
                    <label class="booking-admin-settings-field booking-admin-settings-notice-field">
                      <span>會員預約時顯示的說明文字</span>
                      <textarea id="bookingAdminNotice" maxlength="2000" rows="6" placeholder="例如：&#10;請於預約時間前 10 分鐘抵達。&#10;如需取消或更改時間，請提前聯繫。"></textarea>
                      <small>適合說明報到、遲到及取消規則。支援換行；最多 2,000 字，不會作為 LINE 推播文字。</small>
                    </label>
                    <div class="booking-admin-message-count-row"><output id="bookingAdminNoticeCount" for="bookingAdminNotice" aria-label="預約說明字數">0 / 2,000 字</output></div>
                  </section>
                  <section class="booking-admin-settings-block booking-admin-settings-notice" aria-labelledby="bookingAdminOnsiteEditMessageHeading">
                    <div class="booking-admin-settings-block-heading">
                      <div><span class="booking-admin-settings-eyebrow">會員修改預約時</span><h4 id="bookingAdminOnsiteEditMessageHeading">超過線上修改時間</h4></div>
                      <span class="booking-admin-settings-badge">條件符合才顯示</span>
                    </div>
                    <label class="booking-admin-settings-field booking-admin-settings-notice-field">
                      <span>已超過線上可修改時間時的提示</span>
                      <textarea id="bookingAdminOnsiteEditMessage" maxlength="400" rows="6" required placeholder="此預約已超過線上可修改時間，請至現場洽詢修改預約。"></textarea>
                      <small>只有系統判定已超過線上修改期限時才顯示；提醒會員到現場處理，不會自動更改預約。必填 1–400 字。</small>
                    </label>
                    <div class="booking-admin-message-count-row"><output id="bookingAdminOnsiteEditMessageCount" for="bookingAdminOnsiteEditMessage" aria-label="現場修改提醒字數">0 / 400 字</output></div>
                  </section>
                </div>
              </section>

              <section class="booking-admin-messages-group" aria-labelledby="bookingAdminMessagesLineHeading">
                <div class="booking-admin-messages-group-heading">
                  <span class="booking-admin-messages-step" aria-hidden="true">02</span>
                  <div><h4 id="bookingAdminMessagesLineHeading">LINE 預約通知</h4><p>這兩項文字會加入既有的 LINE 通知格式。以下預覽為示意資料，不會發送測試訊息。</p></div>
                </div>
                <div class="booking-admin-messages-card-grid">
                  <section class="booking-admin-settings-block booking-admin-settings-notice" aria-labelledby="bookingAdminPendingMessageHeading">
                    <div class="booking-admin-settings-block-heading">
                      <div><span class="booking-admin-settings-eyebrow">預約送出後</span><h4 id="bookingAdminPendingMessageHeading">預約申請等待確認</h4></div>
                      <span class="booking-admin-settings-badge">申請階段</span>
                    </div>
                    <label class="booking-admin-settings-field booking-admin-settings-notice-field">
                      <span>會員送出預約申請後的通知文字</span>
                      <textarea id="bookingAdminPendingMessage" maxlength="400" rows="5" required placeholder="我們已收到您的預約申請，請等待管理員確認；確認後會再透過 LINE 通知您。"></textarea>
                      <small>官方帳號依既有流程主動通知會員。此訊息表示「收到申請」，不代表已完成預約確認。必填 1–400 字。</small>
                    </label>
                    <div class="booking-admin-message-count-row"><output id="bookingAdminPendingMessageCount" for="bookingAdminPendingMessage" aria-label="等待確認訊息字數">0 / 400 字</output></div>
                    <div class="booking-admin-message-preview">
                      <strong>LINE 通知格式預覽 <span>示意資料</span></strong>
                      <output id="bookingAdminPendingMessagePreview" class="booking-admin-hours-preview" aria-live="polite"></output>
                    </div>
                  </section>
                  <section class="booking-admin-settings-block booking-admin-settings-notice" aria-labelledby="bookingAdminReminderMessageHeading">
                    <div class="booking-admin-settings-block-heading">
                      <div><span class="booking-admin-settings-eyebrow">預約提醒發送時</span><h4 id="bookingAdminReminderMessageHeading">預約提醒</h4></div>
                      <span class="booking-admin-settings-badge">提醒階段</span>
                    </div>
                    <label class="booking-admin-settings-field booking-admin-settings-notice-field">
                      <span>提醒通知中要附加的文字</span>
                      <textarea id="bookingAdminReminderMessage" maxlength="400" rows="5" required placeholder="例如：請於預約前 10 分鐘抵達。若需異動請提前聯繫。"></textarea>
                      <small>提醒時間仍依會員預約時的選擇。系統自動補上預約日期、時段、人數、電話與各人的項目、費用和技師；這裡只編輯提醒文字。必填 1–400 字。</small>
                    </label>
                    <div class="booking-admin-message-count-row"><output id="bookingAdminReminderMessageCount" for="bookingAdminReminderMessage" aria-label="預約提醒字數">0 / 400 字</output></div>
                    <div class="booking-admin-message-preview">
                      <strong>LINE 通知格式預覽 <span>示意資料</span></strong>
                      <output id="bookingAdminReminderMessagePreview" class="booking-admin-hours-preview" aria-live="polite"></output>
                    </div>
                  </section>
                </div>
              </section>
            </div>
            <p id="bookingAdminMessagesStatus" class="form-message hidden" role="status" aria-live="polite"></p>
            <div class="booking-admin-settings-actions">
              <p><strong>四項訊息一次儲存</strong><span>儲存成功後才同步更新；若其他管理員同時修改，系統會保留本頁草稿並提示衝突，不會直接覆寫。</span><span id="bookingAdminMessagesDraftStatus" class="booking-admin-settings-draft-status" role="status" aria-live="polite">設定載入中…</span></p>
              <div class="booking-admin-settings-action-buttons">
                <button id="bookingAdminMessagesDiscard" class="button button-outline" type="button" disabled>還原未儲存變更</button>
                <button id="bookingAdminMessagesSave" class="button button-dark" type="submit" disabled>儲存所有訊息</button>
              </div>
            </div>
          </form>
        </section>

        <section id="bookingAdminRiskPanel" class="booking-admin-card booking-admin-risk-panel hidden" role="tabpanel" aria-labelledby="bookingAdminRiskSubtab">
          <div class="booking-admin-risk-intro">
            <div><p class="kicker">Booking eligibility</p><h3>爽約與線上預約限制</h3><p>集中管理爽約計次、線上預約限制，以及誤判撤銷與人工解除。</p></div>
            <button id="bookingAdminRiskOpenAdvanceSettings" type="button" class="button button-outline" aria-describedby="bookingAdminRiskAdvanceHint">查看提前預約設定</button>
          </div>
          <p id="bookingAdminRiskAdvanceHint" class="booking-admin-risk-note">提前預約天數與最遠可預約日期仍在「預約共用設定」；本頁爽約政策只限制新的線上預約。</p>
          <div id="bookingAdminRiskMount" class="booking-admin-risk-mount"></div>
        </section>

        <section id="bookingAdminQueuePanel" class="booking-admin-card booking-admin-operations-panel hidden" role="tabpanel" aria-labelledby="bookingAdminQueueSubtab">
          <div class="booking-admin-section-heading booking-admin-operations-heading">
            <div><p class="kicker">Booking operations</p><h3>預約處理</h3><p id="bookingAdminSnapshotModeHint">一般預約與快照收據採不同審核流程，請先選擇要處理的工作類型。</p></div>
          </div>
          <nav class="booking-admin-queue-modes" role="tablist" aria-label="預約處理模式">
            <button id="bookingAdminStandardMode" class="booking-admin-queue-mode active" type="button" role="tab" aria-selected="true" aria-controls="bookingAdminStandardQueueView">
              <span><strong>一般預約</strong><small>確認、修改、完成服務</small></span><b id="bookingAdminStandardModeCount">0</b>
            </button>
            <button id="bookingAdminAccessibleMode" class="booking-admin-queue-mode" type="button" role="tab" aria-selected="false" aria-controls="accessibleAdminQueue">
              <span><strong>快照審核</strong><small>核對收據、服務、票券與點數</small></span><b id="bookingAdminAccessibleModeCount">0</b>
            </button>
          </nav>
          <section id="bookingAdminStandardQueueView" class="booking-admin-queue-view" role="tabpanel" aria-labelledby="bookingAdminStandardMode">
            <div class="booking-admin-queue-toolbar">
              <div><strong>一般預約</strong><small>依預約狀態篩選需要處理的會員預約。</small></div>
              <button id="bookingAdminPhoneCreateButton" class="button button-dark" type="button" disabled>登記預約</button>
              <div class="booking-admin-filter" role="group" aria-label="一般預約狀態篩選">
                <button class="booking-admin-filter-button active" data-booking-filter="pending" type="button">待確認</button>
                <button class="booking-admin-filter-button" data-booking-filter="confirmed" type="button">已確認</button>
                <button class="booking-admin-filter-button" data-booking-filter="completed" type="button">已完成</button>
                <button class="booking-admin-filter-button" data-booking-filter="no_show" type="button">爽約</button>
                <button class="booking-admin-filter-button" data-booking-filter="all" type="button">全部</button>
              </div>
            </div>
            <p id="bookingAdminQueueMessage" class="form-message hidden" role="status"></p>
            <div id="bookingAdminQueue" class="booking-admin-queue"></div>
            <div id="bookingAdminQueueEmpty" class="empty-state compact hidden"><span aria-hidden="true">○</span><p>目前沒有符合條件的一般預約</p></div>
          </section>
        </section>
      </div>`;
    adminView.appendChild(panel);

    const roster = document.getElementById('technicianRosterRoot');
    if (roster) {
      const catalogOnly=roster.dataset.catalogOnly==='true'&&roster.dataset.rootDraftRoster!=='true';
      roster.innerHTML = `
        <nav id="bookingAdminTechnicianSubtabs" class="booking-admin-filter booking-admin-subtabs booking-admin-technician-subtabs" role="tablist" aria-label="技師管理分類">
          <button id="bookingAdminTechniciansSubtab" ${catalogOnly?'hidden disabled':''} class="booking-admin-filter-button active" type="button" role="tab" aria-selected="true" aria-controls="bookingAdminTechniciansPanel">技師設定</button>
          <button id="bookingAdminServicesSubtab" class="booking-admin-filter-button" type="button" role="tab" aria-selected="false" aria-controls="bookingAdminServicesPanel">預約項目</button>
        </nav>
        <p id="technicianCatalogStatus" class="sync-status" role="status">尚未同步預約項目</p>
        <div class="booking-admin-subtab-panels">
        <section id="bookingAdminTechniciansPanel" class="booking-admin-card" role="tabpanel" aria-labelledby="bookingAdminTechniciansSubtab">
          <div id="bookingAdminTechnicianMount" class="booking-admin-technician-mount"></div>
        </section>

        <section id="bookingAdminServicesPanel" class="booking-admin-card hidden" role="tabpanel" aria-labelledby="bookingAdminServicesSubtab">
          <div class="booking-admin-section-heading"><div><p class="kicker">Booking catalog</p><h3>預約項目</h3><p>項目類型與實際預約項目集中在同一頁管理。</p></div></div>
          <div class="booking-admin-catalog-section">
            <div class="booking-admin-list-heading booking-admin-list-heading-first"><strong>項目類型</strong><button id="bookingAdminNewTypeButton" class="button button-outline" type="button">＋ 新增類型</button></div>
            <div id="bookingAdminTypeMessage" class="form-message hidden" role="status"></div>
            <div id="bookingAdminTypeList" class="booking-admin-service-list"></div>
            <section id="bookingAdminPendingTypeRemovals" class="booking-admin-catalog-section" aria-label="待移除的項目類型" hidden>
              <p>另外開通預約後才會移除已標記的類型。若仍有項目使用，可撤回移除。</p>
              <div class="booking-admin-service-list"></div>
            </section>
            <div id="bookingAdminTypeEmpty" class="empty-state compact hidden"><span aria-hidden="true">○</span><p>尚未建立項目類型</p></div>
            <div class="booking-admin-type-order-footer" aria-label="項目類型排序設定">
              <p id="bookingAdminTypeOrderStatus" role="status" aria-live="polite">上下移可先調整類型順序，最後再一鍵儲存。</p>
              <div class="booking-admin-type-order-buttons">
                <button id="bookingAdminDiscardTypeOrderButton" class="button button-outline" type="button" disabled>還原排序</button>
                <button id="bookingAdminSaveTypeOrderButton" class="button button-dark" type="button" disabled>儲存排序</button>
              </div>
            </div>
          </div>
          <div class="booking-admin-catalog-section booking-admin-catalog-services">
            <div class="booking-admin-list-heading"><strong>預約項目</strong></div>
            <div class="booking-admin-actions booking-admin-service-actions">
              <button id="bookingAdminNewServiceButton" class="button button-dark" type="button">＋ 新增項目</button>
              <button id="bookingAdminBatchAddButton" class="button button-outline" type="button">批次新增</button>
              <button id="bookingAdminBatchEditButton" class="button button-outline" type="button" disabled>批次修改</button>
              <button id="bookingAdminBatchDeleteButton" class="button button-danger" type="button" disabled>批次刪除</button>
            </div>
            <div id="bookingAdminServiceMessage" class="form-message hidden" role="status"></div>
            <section id="bookingAdminPendingServiceEdits" hidden aria-label="預存的項目修改">
              <div class="booking-admin-list-heading"><strong>預存的項目修改</strong></div>
              <div class="booking-admin-service-list"></div>
            </section>
            <section id="bookingAdminPendingServiceRemovals" hidden aria-label="待移除的預約項目">
              <div class="booking-admin-list-heading"><strong>開通後移除的項目</strong></div>
              <div class="booking-admin-service-list"></div>
            </section>
            <div id="bookingAdminServiceList" class="booking-admin-service-list"></div>
            <div id="bookingAdminServiceEmpty" class="empty-state compact hidden"><span aria-hidden="true">○</span><p>尚未建立預約項目</p></div>
          </div>
        </section>

        </div>`;
    }


    const modal = document.createElement('div');
    modal.id = 'bookingAdminCrudModal';
    modal.className = 'booking-admin-modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `<div class="booking-admin-modal-card"><div class="booking-admin-modal-heading"><div><p class="kicker">Booking editor</p><h2 id="bookingAdminCrudModalTitle">管理</h2></div><button id="bookingAdminCrudModalClose" class="booking-admin-modal-close" type="button" aria-label="關閉">×</button></div><div id="bookingAdminCrudModalBody"></div></div>`;
    document.body.appendChild(modal);

    cacheElements();
    bindEvents();
    syncServiceCatalogAccess();
    syncSnapshotModeAvailability();
    setSubtab(state.subtab);
    if (els.bookingAdminTechniciansSubtab) setTechnicianSubtab(state.technicianSubtab);
    if (els.technicianPanel) {
      let visible = false;
      const reconcile = () => {
        const next = !els.technicianPanel.classList.contains('hidden') && !els.technicianPanel.hidden;
        if (next && !visible) void refreshTechnicianCatalog();
        visible = next;
      };
      new MutationObserver(reconcile).observe(els.technicianPanel, { attributes: true, attributeFilter: ['class', 'hidden'] });
      reconcile();
    }
    window.addEventListener('focus', updateNoShowButtons);
    startBookingBadgeSync();
    openInitialBookingPanel();
  }

  function handleAdminSessionReady() {
    startBookingBadgeSync();
    if (!openInitialBookingPanel() && rootBookingQueueVisible()) void refreshRootQueue();
  }

  function openInitialBookingPanel() {
    if (window.MemberAdminInitialPanel !== 'booking' || !window.MemberAdminSession?.isReady?.()) return false;
    window.MemberAdminInitialPanel = '';
    activateBookingPanel();
    return true;
  }

  function cacheElements() {
    [
      'bookingTab','bookingPanel','bookingAdminSyncStatus','bookingAdminSettingsForm','bookingAdminStartTime','bookingAdminEndTime','bookingAdminSlotInterval','bookingAdminHoursPreview','bookingAdminAdvanceDays','bookingAdminMaxAdvanceDays','bookingAdminMaxAdvanceMonths','bookingAdminPendingBookingLimit','bookingAdminPhoneNumber','bookingAdminStoreServiceName','bookingAdminStoreServiceMinutes','bookingAdminAppendFrontdeskCopyLink','bookingAdminAllowMemberBookingEdit','bookingAdminReceiptReviewEnabled','bookingAdminSnapshotLocationRequired','bookingAdminNotice','bookingAdminOnsiteEditMessage','bookingAdminMessagesForm','bookingAdminMessagesStatus','bookingAdminMessagesDraftStatus','bookingAdminMessagesSave','bookingAdminMessagesDiscard','bookingAdminPendingMessage','bookingAdminPendingMessagePreview','bookingAdminReminderMessage','bookingAdminReminderMessagePreview','bookingAdminSettingsMessage','bookingAdminDraftStatus','bookingAdminDiscardSettingsButton','bookingAdminSaveSettingsButton',
      'bookingAdminNewTypeButton','bookingAdminTypeMessage','bookingAdminTypeList','bookingAdminTypeEmpty','bookingAdminTypeOrderStatus','bookingAdminDiscardTypeOrderButton','bookingAdminSaveTypeOrderButton','bookingAdminServiceCount','bookingAdminPendingCount','bookingAdminAccessiblePendingCount','bookingAdminConfirmedCount',
      'bookingAdminSubtabs','bookingAdminTechnicianSubtabs','technicianPanel','technicianCatalogStatus','bookingAdminTechniciansSubtab','bookingAdminServicesSubtab','bookingAdminSettingsSubtab','bookingAdminMessagesSubtab','bookingAdminRiskSubtab','bookingAdminRiskPanel','bookingAdminRiskMount','bookingAdminRiskOpenAdvanceSettings','bookingAdminQueueSubtab','bookingAdminQueueSubtabCount','bookingAdminTechniciansPanel','bookingAdminServicesPanel','bookingAdminSettingsPanel','bookingAdminMessagesPanel','bookingAdminQueuePanel','bookingAdminStandardMode','bookingAdminAccessibleMode','bookingAdminStandardModeCount','bookingAdminAccessibleModeCount','bookingAdminStandardQueueView','bookingAdminNewServiceButton','bookingAdminBatchAddButton','bookingAdminBatchEditButton','bookingAdminBatchDeleteButton','bookingAdminServiceMessage','bookingAdminServiceList','bookingAdminPendingServiceEdits','bookingAdminPendingServiceRemovals','bookingAdminServiceEmpty','bookingAdminQueue','bookingAdminQueueMessage','bookingAdminQueueEmpty','bookingAdminPhoneCreateButton',
      'bookingAdminCrudModal','bookingAdminCrudModalTitle','bookingAdminCrudModalBody','bookingAdminCrudModalClose'
    ].forEach((id) => { els[id] = document.getElementById(id); });
  }

  function bindEvents() {
    els.bookingTab.addEventListener('click', activateBookingPanel);
    PRIMARY_TAB_IDS.forEach((id) => document.getElementById(id)?.addEventListener('click', deactivateBookingPanel));
    els.bookingAdminSettingsForm.addEventListener('submit', saveSettings);
    els.bookingAdminMessagesForm.addEventListener('submit', saveMessages);
    els.bookingAdminMessagesForm.addEventListener('input', (event) => {
      if (!MESSAGE_INPUT_IDS.includes(event.target?.id)) return;
      if (event.target === els.bookingAdminPendingMessage) renderPendingMessagePreview();
      if (event.target === els.bookingAdminReminderMessage) renderReminderMessagePreview();
      updateMessagesDraft();
    });
    els.bookingAdminMessagesDiscard.addEventListener('click', () => {
      if (state.messagesSaving || !state.messagesDirty || !canUseBookingSetting('messages')) return;
      renderMessages(true);
      showMessage(els.bookingAdminMessagesStatus, '已還原至目前儲存的訊息；未儲存的修改已捨棄。', 'success');
    });
    els.bookingAdminSettingsForm.addEventListener('input', (event) => { if (SETTINGS_INPUT_IDS.includes(event.target?.id)) updateSettingsDraft(); });
    els.bookingAdminSettingsForm.addEventListener('change', (event) => { if (SETTINGS_INPUT_IDS.includes(event.target?.id)) updateSettingsDraft(); });
    els.bookingAdminDiscardSettingsButton.addEventListener('click', () => {
      if (state.busy || !state.settingsDirty) return;
      renderSettings(true);
      showMessage(els.bookingAdminSettingsMessage, '已還原至目前儲存的設定；未儲存的更改已捨棄。', 'success');
    });
    const snapshotRows = document.getElementById('bookingAdminSnapshotLocationRows');
    if (snapshotRows) new MutationObserver(() => updateSettingsDraft()).observe(snapshotRows, { childList: true, subtree: true });
    window.TicketLocationEditors?.snapshot?.init();
    ['bookingAdminStartTime','bookingAdminEndTime','bookingAdminSlotInterval'].forEach((id) => els[id].addEventListener('input', renderHoursPreview));
    els.bookingAdminNewTypeButton?.addEventListener('click', () => openTypeModal(null));
    els.bookingAdminSaveTypeOrderButton?.addEventListener('click', saveTypeOrder);
    els.bookingAdminDiscardTypeOrderButton?.addEventListener('click', discardTypeOrder);
    els.bookingAdminTechniciansSubtab?.addEventListener('click', () => setTechnicianSubtab('technicians'));
    els.bookingAdminServicesSubtab?.addEventListener('click', () => setTechnicianSubtab('services'));
    els.bookingAdminSettingsSubtab.addEventListener('click', () => setSubtab('settings'));
    els.bookingAdminMessagesSubtab.addEventListener('click', () => setSubtab('messages'));
    els.bookingAdminRiskSubtab.addEventListener('click', () => setSubtab('risk'));
    els.bookingAdminRiskOpenAdvanceSettings.addEventListener('click', () => {
      if(!canUseBookingSetting('shared'))return;
      setSubtab('settings');
      els.bookingAdminAdvanceDays.focus();
    });
    bindTabKeys(els.bookingAdminSubtabs, [els.bookingAdminSettingsSubtab, els.bookingAdminMessagesSubtab, els.bookingAdminRiskSubtab, els.bookingAdminQueueSubtab]);
    bindTabKeys(els.bookingAdminTechnicianSubtabs, [els.bookingAdminTechniciansSubtab, els.bookingAdminServicesSubtab]);
    els.bookingAdminQueueSubtab.addEventListener('click', () => {
      const entering = state.subtab !== 'queue';
      setSubtab('queue');
      if (entering && rootPendingQueueAllowed()) void refreshRootQueue();
    });
    window.addEventListener('member-admin:booking-calendar-date-opened', (event) => {
      const date = event.detail?.date;
      if (!rootPendingQueueAllowed() || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') ||
        els.bookingPanel.hidden || els.bookingPanel.classList.contains('hidden')) return;
      const entering = state.subtab !== 'queue';
      if (entering) setSubtab('queue');
      if (state.queueMode !== 'standard') setQueueMode('standard');
      const cancellationPanel = document.getElementById('bookingCancellationReview');
      if (cancellationPanel && !cancellationPanel.classList.contains('hidden'))
        window.dispatchEvent(new Event('member-admin:native-cancellation-closed'));
      if (!rootBookingQueueVisible() || (state.rootEditSelectedDate === date && (state.rootEditRead || state.rootEditDay))) return;
      clearRootEditDay();
      setFilter('pending');
      state.rootEditSelectedDate = date;
      if (entering) void refreshRootQueue();
      void loadRootEditDay(date);
    });
    window.addEventListener('native-admin:access-ended', clearRootBookingQueue);
    if (window.NativeAdminWorkbench) {
      window.addEventListener('pagehide', clearRootBookingQueue);
      window.addEventListener('member-admin:native-cancellation-opened', () => {
        if (!state.rootEditSelectedDate && !ROOT_STATUS_FILTERS.has(state.filter)) return;
        clearRootEditDay();
        clearRootStatus();
        renderBookings();
      });
      window.addEventListener('member-admin-session-cleared', clearRootBookingQueue);
    }
    els.bookingAdminPhoneCreateButton.addEventListener('click', () => openPhoneBookingModal());
    els.bookingAdminStandardMode.addEventListener('click', () => setQueueMode('standard'));
    els.bookingAdminAccessibleMode.addEventListener('click', () => setQueueMode('accessible'));
    els.bookingAdminNewServiceButton?.addEventListener('click', () => openServiceModal(null));
    els.bookingAdminBatchAddButton?.addEventListener('click', () => openBatchModal('create'));
    els.bookingAdminBatchEditButton?.addEventListener('click', () => openBatchModal('update'));
    els.bookingAdminBatchDeleteButton?.addEventListener('click', batchDelete);
    els.bookingAdminCrudModalClose.addEventListener('click', closeModal);
    els.bookingAdminCrudModal.addEventListener('click', (event) => { if (event.target === els.bookingAdminCrudModal && window.matchMedia('(max-width:768px)').matches) closeModal(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeModal(); });
    document.querySelectorAll('[data-booking-filter]').forEach((button) => button.addEventListener('click', () => {
      const filter = button.dataset.bookingFilter || 'pending';
      const native = rootBookingQueueVisible();
      if (native && button.classList.contains('active') && filter === state.filter && !state.rootEditSelectedDate) {
        if (ROOT_STATUS_FILTERS.has(filter)) void refreshRootStatus(true);
        else void refreshRootQueue(true);
        return;
      }
      if (native && state.rootEditSelectedDate) clearRootEditDay();
      setFilter(filter);
    }));
    window.addEventListener('beforeunload', teardownRealtime);
    window.addEventListener('beforeunload', clearCatalogPriceRefresh);
    window.addEventListener('beforeunload', (event) => {
      if (!typeOrderChanged()) return;
      event.preventDefault();
      event.returnValue = '';
    });
    window.addEventListener('member-admin-session-ready', handleAdminSessionReady);
    window.addEventListener('member-admin:frontdesk-rejection-settings-updated', () => void refreshAll(false));
    window.addEventListener('member-admin:technician-order-saved',({detail})=>{
      if(!canConfigureBooking() || detail?.generation!==window.BusinessContext?.generation ||
        detail?.business!==(window.BusinessContext?.slug||state.config?.business) || !Array.isArray(detail?.rows))return;
      if(state.loading)state.refreshQueued=true;
      const positions=new Map(detail.rows.map(row=>[row.technicianId,row.sortOrder]));
      // Preserve this panel's own permission filters and entity versions.
      state.booking.technicians=state.booking.technicians.map(row=>positions.has(row.technicianId)
        ? {...row,sortOrder:positions.get(row.technicianId)} : row).sort((a,b)=>a.sortOrder-b.sortOrder);
    });
    window.addEventListener('member-admin:booking-snapshot-request', handleOperationalSnapshotRequest);
    window.addEventListener('member-admin:booking-focus', handleOperationalBookingFocus);
    window.addEventListener('admin:accessible-receipts-updated', handleAccessibleReceiptsUpdated);
    window.addEventListener('native-admin:booking-summary-updated', onRootStatusSync);
    document.addEventListener('visibilitychange', () => {
      if (state.rootStatusSyncQueued && document.visibilityState !== 'hidden') refreshRootStatusFromSync();
    });
  }

  function syncSnapshotModeAvailability() {
    const allowed=snapshotModeAllowed();
    const active=document.activeElement;
    const focusedSnapshot=active===els.bookingAdminAccessibleMode || document.getElementById('accessibleAdminQueue')?.contains(active);
    for (const id of ['bookingAdminSnapshotSettings','bookingAdminAccessibleStat','bookingAdminAccessibleMode','bookingAdminSnapshotModeHint']) {
      const node=document.getElementById(id);
      if (!node) continue;
      const visible=id==='bookingAdminSnapshotSettings'?canConfigureSnapshot():allowed;
      node.hidden=!visible;
      node.classList.toggle('hidden',!visible);
    }
    if (els.bookingAdminAccessibleMode) els.bookingAdminAccessibleMode.disabled=!allowed;
    if (!allowed && state.queueMode==='accessible') {
      for(const id of ['accessibleAdminModal','accessibleAdminRecordModal']){
        const modal=document.getElementById(id);
        if(modal&&!modal.classList.contains('hidden'))modal.dispatchEvent(new CustomEvent('business-access-revoked',{bubbles:true}));
      }
      setQueueMode('standard');
      if(focusedSnapshot)els.bookingAdminStandardMode?.focus();
    }
    if (els.bookingTab && els.bookingAdminPendingCount) renderBookingPendingBadge(state.unreadCount,state.pendingCount);
    updateSettingsDraft();
  }
  function setQueueMode(mode) {
    const priorMode=state.queueMode;
    state.queueMode = mode === 'accessible' && snapshotModeAllowed() ? 'accessible' : 'standard';
    if(priorMode==='accessible'&&state.queueMode!=='accessible')invalidateSnapshotCorrectionNavigation();
    const standard = state.queueMode === 'standard';
    if (!standard && window.NativeAdminWorkbench && ROOT_STATUS_FILTERS.has(state.filter)) {
      clearRootStatus();
      renderBookings();
    }
    els.bookingAdminStandardMode?.classList.toggle('active', standard);
    els.bookingAdminStandardMode?.setAttribute('aria-selected', String(standard));
    els.bookingAdminAccessibleMode?.classList.toggle('active', !standard);
    els.bookingAdminAccessibleMode?.setAttribute('aria-selected', String(!standard));
    els.bookingAdminStandardQueueView?.classList.toggle('hidden', !standard);
    const accessible = document.getElementById('accessibleAdminQueue');
    accessible?.classList.toggle('hidden', standard);
    els.bookingAdminQueuePanel?.setAttribute('data-queue-mode', state.queueMode);
    window.dispatchEvent(new CustomEvent('member-admin:booking-queue-mode-changed',{detail:{mode:state.queueMode}}));
  }

  function bindTabKeys(nav, tabs) {
    nav?.addEventListener('keydown', (event) => {
      const available = tabs.filter(tab => tab && !tab.hidden && !tab.disabled);
      const index = available.indexOf(document.activeElement);
      if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
      available[next].click();
      available[next].focus();
    });
  }

  function setTechnicianSubtab(subtab) {
    if (els.bookingAdminTechniciansSubtab?.disabled) subtab = 'services';
    state.technicianSubtab = subtab;
    const tabs = {
      technicians: [els.bookingAdminTechniciansSubtab, els.bookingAdminTechniciansPanel],
      services: [els.bookingAdminServicesSubtab, els.bookingAdminServicesPanel],
    };
    Object.entries(tabs).forEach(([key, [tab, panel]]) => {
      const active = key === subtab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.classList.toggle('hidden', !active);
    });
  }

  const canUseBookingSetting=key=>window.BusinessWorkspace?.canUseBookingSetting?.(key)!==false;
  let riskSettingAllowed=canUseBookingSetting('risk');
  let riskAccessRevision=0;
  let riskNeedsReload=false;
  let riskReload=null;

  function renderRiskSettings() {
    if (!canUseBookingSetting('risk') || riskNeedsReload) return;
    const revision=riskAccessRevision;
    const request=(action,body)=>{
      if (revision!==riskAccessRevision) throw new Error('請重新開啟爽約與預約限制設定。');
      return bookingRiskRequest(action,body);
    };
    window.BookingRiskSettings?.mount(els.bookingAdminRiskMount,{data:state.booking.noShowRisk,request});
  }

  function loadRiskSettingsAfterRegrant() {
    const mount=els.bookingAdminRiskMount;
    if (!mount || !riskNeedsReload || riskReload || !canUseBookingSetting('risk')) return;
    const revision=riskAccessRevision;
    const status=document.createElement('p');
    status.setAttribute('role','status');
    status.textContent='正在載入最新爽約政策…';
    mount.replaceChildren(status);
    riskReload=bookingRiskRequest('get',{}).then(result=>{
      if (revision!==riskAccessRevision || !canUseBookingSetting('risk')) return;
      if (!result?.policy) throw new Error('無法載入最新政策');
      riskNeedsReload=false;
      mount.replaceChildren();
      renderRiskSettings();
    }).catch(()=>{
      if (revision===riskAccessRevision) status.textContent='無法載入最新政策，請再點一次本分頁重試。';
    }).finally(()=>{
      if (revision===riskAccessRevision) riskReload=null;
    });
  }


  function setSubtab(subtab) {
    const native = Boolean(window.NativeAdminWorkbench);
    const parked = parkedBooking();
    if(native)for(const row of els.bookingPanel.querySelectorAll('[data-booking-customer-count]')){
      const hidden=parked||(row.id==='bookingAdminAccessibleStat'&&!snapshotModeAllowed());
      row.hidden=hidden;row.classList.toggle('hidden',hidden);
    }
    const notice = document.getElementById('closedBookingSettingsNotice');
    if (notice) notice.hidden = !parked;
    const activationHint=document.getElementById('bookingAdminSettingsActivationHint');
    if (activationHint) activationHint.textContent=parked?'另行開通預約後套用':'儲存後立即套用';
    const calendar = document.getElementById('bookingOverviewCalendarWorkspace');
    if (calendar && native) calendar.hidden = parked;
    const allowed = ['settings', 'messages', 'risk', 'queue'];
    const visibility={
      settings:canUseBookingSetting('shared'),
      messages:canUseBookingSetting('messages'),
      risk:canUseBookingSetting('risk'),
      queue:!parked&&(!native||rootPendingQueueAllowed()),
    };
    const advanceShortcut=els.bookingAdminRiskOpenAdvanceSettings;
    if(advanceShortcut){advanceShortcut.hidden=!visibility.settings;advanceShortcut.classList.toggle('hidden',!visibility.settings);}
    const rootQueue=visibility.queue;
    const wasQueue = state.subtab === 'queue';
    state.subtab=visibility[subtab]?subtab:(visibility.queue&&!native?'queue':allowed.find(key=>visibility[key]));
    if(wasQueue&&state.subtab!=='queue')invalidateSnapshotCorrectionNavigation();
    if (native && els.bookingAdminQueueSubtab) {
      els.bookingAdminQueueSubtab.hidden = !rootQueue;
      els.bookingAdminQueueSubtab.disabled = !rootQueue;
      els.bookingAdminQueueSubtab.classList.toggle('hidden', !rootQueue);
      els.bookingAdminPhoneCreateButton.classList.toggle('hidden',!rootQueue);
      els.bookingAdminQueuePanel.querySelector('.booking-admin-queue-modes')?.classList.toggle('hidden',!rootQueue || !snapshotModeAllowed());
      if (state.subtab==='queue' && !wasQueue) clearRootStatus();
      if (state.subtab!=='queue' && (wasQueue || state.booking.bookings.length || state.rootQueueRead ||
        state.rootEditRead || state.rootEditDay || state.rootStatusRead || state.rootStatusResult)) clearRootBookingQueue();
    }
    const tabs = {
      settings: [els.bookingAdminSettingsSubtab, els.bookingAdminSettingsPanel],
      messages: [els.bookingAdminMessagesSubtab, els.bookingAdminMessagesPanel],
      risk: [els.bookingAdminRiskSubtab, els.bookingAdminRiskPanel],
      queue: [els.bookingAdminQueueSubtab, els.bookingAdminQueuePanel],
    };
    Object.entries(tabs).forEach(([key, pair]) => {
      const [tab, panel] = pair;
      const active = key === state.subtab;
      if(tab){tab.hidden=!visibility[key];tab.disabled=!visibility[key];tab.classList.toggle('hidden',!visibility[key]);}
      tab?.classList.toggle('active', active);
      tab?.setAttribute('aria-selected', String(active));
      if (tab) tab.tabIndex = active ? 0 : -1;
      panel?.classList.toggle('hidden', !active);
    });
    if (native && state.subtab !== 'queue') window.dispatchEvent(new Event('member-admin:native-cancellation-closed'));
    if (state.subtab === 'queue') setQueueMode(state.queueMode);
    else if (native && wasQueue && state.queueMode === 'accessible') setQueueMode('standard');
    if (state.subtab === 'risk') loadRiskSettingsAfterRegrant();
  }

  function activateBookingPanel() {
    if (els.bookingTab.disabled || els.bookingTab.hidden) return;
    PRIMARY_TAB_IDS.forEach((id) => document.getElementById(id)?.setAttribute('aria-selected', 'false'));
    PRIMARY_PANEL_IDS.forEach((id) => document.getElementById(id)?.classList.add('hidden'));
    els.bookingTab.setAttribute('aria-selected', 'true');
    // Shared navigation also sets the hidden attribute when switching panels.
    els.bookingPanel.hidden = false;
    els.bookingPanel.classList.remove('hidden');
    if (!canConfigureBooking()) return;
    if (!parkedBooking()) window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-opened'));
    setSubtab(state.subtab);
    if (!state.loading) refreshAll(false, true);
    else if (rootBookingQueueVisible()) void refreshRootQueue();
  }

  function rootBookingQueueVisible() {
    return rootPendingQueueAllowed() && state.subtab==='queue' && !els.bookingPanel.hidden && !els.bookingPanel.classList.contains('hidden');
  }

  function invalidateRootRead() {
    state.rootQueueRead = null;
  }

  function applyFilterStyle() {
    els.bookingAdminQueuePanel.querySelectorAll('[data-booking-filter]').forEach(button =>
      button.classList.toggle('active', button.dataset.bookingFilter === state.filter));
  }

  function clearRootStatus() {
    if (els.bookingAdminCrudModalBody.querySelector('[data-native-booking-no-show],[data-native-booking-benefits]') ||
        (ROOT_STATUS_FILTERS.has(state.filter) &&
          els.bookingAdminCrudModalBody.querySelector('[data-native-booking-settlement]'))) closeModal(true);
    state.rootStatusRead=null;
    state.rootStatusResult=null;
    state.rootStatusSyncQueued=false;
    state.filter='pending';
    applyFilterStyle();
    clearMessage(els.bookingAdminQueueMessage);
  }

  function rootStatusVisible() {
    return rootBookingQueueVisible() && state.queueMode==='standard' &&
      ROOT_STATUS_FILTERS.has(state.filter) && Boolean(window.NativeAdminWorkbench?.getSession());
  }

  function rootStatusSyncVisible() {
    return rootStatusVisible() && (state.filter==='confirmed' || state.filter==='all');
  }

  function onRootStatusSync(event) {
    const session=window.NativeAdminWorkbench?.getSession();
    if (window.NativeAdminWorkbench) renderBookingPendingBadge(0,0,0);
    const {revision,business,generation}=event.detail||{};
    if (!session || typeof revision!=='string' || !revision ||
        business!==session.config?.business || generation!==window.BusinessContext?.generation) return;
    const last=state.rootStatusSyncSignal;
    if (last?.revision===revision && last.config===session.config && last.generation===generation) return;
    state.rootStatusSyncSignal={revision,config:session.config,generation};
    if (rootStatusSyncVisible()) refreshRootStatusFromSync();
  }

  function refreshRootStatusFromSync() {
    if (!rootStatusSyncVisible()) {state.rootStatusSyncQueued=false;return;}
    const read=state.rootStatusRead;
    // Invalidate a superseded response and coalesce any further same-view
    // revisions. No extra polling; hidden pages wait until visible again.
    if (read?.view===state.filter) read.superseded=true;
    if (read?.view===state.filter || document.visibilityState==='hidden') {
      state.rootStatusSyncQueued=true;return;
    }
    state.rootStatusSyncQueued=false;
    void refreshRootStatus();
  }

  async function refreshRootStatus(manual=false) {
    if (!rootStatusVisible() || state.rootStatusRead?.view===state.filter) return;
    const read={view:state.filter,snapshot:window.BusinessContext?.generation};
    const current=()=>state.rootStatusRead===read && state.filter===read.view &&
      !read.superseded && read.snapshot===window.BusinessContext?.generation && rootStatusVisible();
    state.rootStatusRead=read;
    state.rootStatusResult=null;
    renderBookings();
    showMessage(els.bookingAdminQueueMessage,'正在讀取預約紀錄…','info');
    try {
      const result=await window.NativeAdminWorkbench.request('admin.booking.status.records',{view:read.view});
      if (!current()) return;
      if (!Array.isArray(result?.bookings) || result.bookings.some(row=>!row?.bookingId ||
        !Object.hasOwn(STATUS_LABELS,row.status) || (read.view!=='all' && row.status!==read.view)))
        throw clientError('API_RESPONSE_ERROR','預約紀錄不完整，請重新讀取。');
      state.rootStatusResult={view:read.view,bookings:result.bookings};
      renderBookings();
      if (manual) showMessage(els.bookingAdminQueueMessage,'預約紀錄已更新。','success');
      else clearMessage(els.bookingAdminQueueMessage);
      return true;
    } catch(error) {
      if (!current()) return;
      if (!rootQueueDenied(error))
        showMessage(els.bookingAdminQueueMessage,error?.message||'無法讀取預約紀錄，請重新讀取。','error');
    } finally {
      if (state.rootStatusRead===read) {
        state.rootStatusRead=null;
        if (state.rootStatusSyncQueued) refreshRootStatusFromSync();
      }
    }
  }

  function clearRootEditDay() {
    state.rootEditRead=null;
    state.rootEditDay=null;
    state.rootEditSelectedDate='';
    if(els.bookingAdminCrudModalBody.querySelector('[data-native-booking-edit],[data-native-booking-settlement],[data-native-booking-no-show],[data-native-booking-benefits],[data-native-booking-correction]')) closeModal(true);
  }

  async function loadRootEditDay(date) {
    if(!rootBookingQueueVisible() || !date || state.rootEditSelectedDate!==date) return false;
    const read={date,generation:window.BusinessContext?.generation,queue:state.rootQueueGeneration};
    const current=()=>state.rootEditRead===read && read.generation===window.BusinessContext?.generation &&
      read.queue===state.rootQueueGeneration && rootBookingQueueVisible() && state.rootEditSelectedDate===date;
    state.rootEditRead=read;
    try {
      const result=await window.NativeAdminWorkbench.request('admin.booking.participants.edit-list',{date});
      if(!current()) return false;
      if(!Array.isArray(result?.bookings)||!result.groups||typeof result.groups!=='object')
        throw clientError('API_RESPONSE_ERROR','當日預約資料不完整。');
      state.rootEditDay={...result,date,byId:new Map(result.bookings.map(row=>[row.bookingId,row]))};
      renderBookings();
      showMessage(els.bookingAdminQueueMessage,result.bookings.length?'已載入當日預約。':'當天沒有可修改的預約。','success');
      return true;
    } catch(error) {
      if(!current()) return false;
      if(!rootQueueDenied(error)){
        state.rootEditDay=null;
        renderBookings();
        showMessage(els.bookingAdminQueueMessage,error?.message||'無法讀取當日預約。','error');
      }
      return false;
    } finally {
      if(state.rootEditRead===read) state.rootEditRead=null;
    }
  }

  function clearRootBookingQueue() {
    if(els.bookingAdminCrudModalBody.querySelector('[data-native-phone-registration],[data-native-booking-benefits],[data-native-booking-correction]')) closeModal(true);
    clearRootEditDay();
    state.rootQueueGeneration++;
    state.rootStatusSyncSignal=null;
    clearRootStatus();
    invalidateRootRead();
    state.booking.bookings = [];
    state.booking.rootRejectionReasons = [];
    state.bookingRenderSignatures.clear();
    els.bookingAdminQueue.replaceChildren();
    els.bookingAdminQueueEmpty.classList.add('hidden');
    renderStats();
    clearMessage(els.bookingAdminQueueMessage);
  }

  function rootQueueDenied(error) {
    if (![401, 403].includes(error?.status)) return false;
    clearRootBookingQueue();
    showMessage(els.bookingAdminQueueMessage, error.message || '無法讀取待確認預約。', 'error');
    return true;
  }

  // The workbench queue is independently authorized. A settings refresh must
  // never replace these rows or delay confirmation behind unrelated requests.
  async function refreshRootQueue(manual = false) {
    if (!rootBookingQueueVisible()) return;
    const scope = window.BusinessContext?.generation;
    if (state.rootQueueRead && state.rootQueueRead.scope === scope) return;
    const read = { scope };
    state.rootQueueRead = read;
    if (manual) clearMessage(els.bookingAdminQueueMessage);
    try {
      const result = await window.NativeAdminWorkbench.request('admin.booking.pending-confirmations', {});
      if (state.rootQueueRead !== read) return;
      if (scope !== window.BusinessContext?.generation || !rootBookingQueueVisible()) return clearRootBookingQueue();
      if (!Array.isArray(result?.bookings)) throw clientError('API_RESPONSE_ERROR', '待確認預約資料不完整，請重新整理。');
      const reasons = Array.isArray(result.rejectionReasons) ? result.rejectionReasons : [];
      const changed = JSON.stringify(state.booking.bookings) !== JSON.stringify(result.bookings) ||
        JSON.stringify(state.booking.rootRejectionReasons || []) !== JSON.stringify(reasons);
      state.booking.rootRejectionReasons = reasons;
      state.booking.bookings = result.bookings;
      if (changed) renderBookings();
      else if (!ROOT_STATUS_FILTERS.has(state.filter)) els.bookingAdminQueueEmpty.classList.toggle('hidden', (state.rootEditDay?.bookings||result.bookings).length > 0);
      window.NativeBookingRelayRooms?.refresh();
      renderStats();
      if (manual) showMessage(els.bookingAdminQueueMessage, '待確認預約已更新。', 'success');
      return true;
    } catch (error) {
      if (state.rootQueueRead !== read) return;
      if (scope !== window.BusinessContext?.generation || !rootBookingQueueVisible()) return clearRootBookingQueue();
      if (!rootQueueDenied(error)) showMessage(els.bookingAdminQueueMessage, error?.message || '待確認預約同步失敗。', 'error');
    } finally {
      if (state.rootQueueRead === read) invalidateRootRead();
    }
  }

  function invalidateSnapshotCorrectionNavigation() {
    state.snapshotCorrectionNavigationEpoch++;
    if (els.bookingAdminCrudModalBody.querySelector('[data-snapshot-booking-correction]')) closeModal(true);
  }

  function deactivateBookingPanel() {
    invalidateSnapshotCorrectionNavigation();
    if (window.NativeAdminWorkbench) {
      clearRootBookingQueue();
      window.dispatchEvent(new Event('member-admin:native-cancellation-closed'));
    }
    els.bookingTab.setAttribute('aria-selected', 'false');
    els.bookingPanel.classList.add('hidden');
    window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-closed'));
  }

  async function context() {
    if (!window.MemberAdminSession || typeof window.MemberAdminSession.wait !== 'function') {
      throw clientError('AUTH_REQUIRED', '管理端登入服務尚未準備完成。');
    }
    const session = await window.MemberAdminSession.wait();
    state.config = session.config;
    return { config: session.config, idToken: session.idToken };
  }

  function renderBookingPendingBadge(unreadCount, pendingCount, accessiblePendingCount = state.accessiblePendingCount) {
    if(window.NativeAdminWorkbench){
      const {workbenchPendingBookings,workbenchPendingSnapshots}=document.documentElement.dataset;
      if(workbenchPendingBookings!==undefined)pendingCount=workbenchPendingBookings;
      if(workbenchPendingSnapshots!==undefined)accessiblePendingCount=workbenchPendingSnapshots;
      if(window.BusinessWorkspace?.allows('booking')!==true)pendingCount=0;
    }
    const unread = Math.max(0, Number(unreadCount || 0));
    const pending = Math.max(0, Number(pendingCount || 0));
    const receivedAccessiblePending = Math.max(0, Number(accessiblePendingCount || 0));
    const accessiblePending = snapshotModeAllowed() ? receivedAccessiblePending : 0;
    const totalActionable = pending + accessiblePending;
    state.unreadCount = unread;
    state.pendingCount = pending;
    state.accessiblePendingCount = receivedAccessiblePending;
    const nativeSummary=window.NativeAdminWorkbench?document.documentElement.dataset:null;
    els.bookingAdminPendingCount.textContent = nativeSummary&&nativeSummary.workbenchPendingBookings===undefined?'—':String(pending);
    if(nativeSummary&&els.bookingAdminConfirmedCount)els.bookingAdminConfirmedCount.textContent=window.BusinessWorkspace?.allows('booking')===true?(nativeSummary.workbenchConfirmedBookings??'—'):'—';
    if (els.bookingAdminAccessiblePendingCount) els.bookingAdminAccessiblePendingCount.textContent = nativeSummary&&nativeSummary.workbenchPendingSnapshots===undefined?'—':String(accessiblePending);
    if (els.bookingAdminStandardModeCount) els.bookingAdminStandardModeCount.textContent = String(pending);
    if (els.bookingAdminAccessibleModeCount) els.bookingAdminAccessibleModeCount.textContent = String(accessiblePending);
    els.bookingAdminQueueSubtabCount.textContent = totalActionable ? `（${totalActionable}）` : '';
    els.bookingTab.dataset.unreadCount = String(unread);
    els.bookingTab.dataset.pendingCount = String(pending);
    els.bookingTab.dataset.accessiblePendingCount = String(accessiblePending);
    els.bookingTab.dataset.badgeCount = String(totalActionable);
    const badge = els.bookingTab.querySelector('.booking-nav-count');
    if (badge) {
      badge.textContent = String(totalActionable);
      badge.hidden = totalActionable === 0;
    }
    const labels = [];
    if (unread) labels.push(`${unread} 筆未讀更新`);
    if (pending) labels.push(`${pending} 筆一般預約待確認`);
    if (accessiblePending) labels.push(`${accessiblePending} 筆快照預約待審核`);
    els.bookingTab.setAttribute('aria-label', labels.length ? `預約，${labels.join('，')}` : '預約');
    els.bookingTab.title = labels.join('；');
  }

  function handleAccessibleReceiptsUpdated(event) {
    const submissions = Array.isArray(event?.detail?.submissions) ? event.detail.submissions : [];
    renderBookingPendingBadge(state.unreadCount, state.pendingCount, submissions.length);
  }

  async function refreshBookingBadge() {
    if (window.NativeAdminWorkbench || window.BusinessWorkspace?.allows('booking') === false || isBackgroundE2ERunner()) return false;
    if (state.badgeLoading) {
      state.badgeQueued = true;
      return false;
    }
    state.badgeLoading = true;
    try {
      const summary = await bookingRequest('admin.booking.summary');
      state.latestNotificationId = Math.max(0, Number(summary?.latestNotificationId || 0));
      renderBookingPendingBadge(
        Number(summary?.unreadCount || 0),
        Number(summary?.pendingCount || 0),
        Number(summary?.accessibleReceiptPendingCount || 0),
      );
      return true;
    } catch (error) {
      console.warn('booking nav badge refresh failed', error);
      return false;
    } finally {
      state.badgeLoading = false;
      if (state.badgeQueued) {
        state.badgeQueued = false;
        window.setTimeout(() => { refreshBookingBadge(); }, 0);
      }
    }
  }

  async function markBookingNotificationsRead() {
    if (isBackgroundE2ERunner()) return false;
    try {
      const result = await bookingRequest('admin.booking.notifications.read', {
        throughNotificationId: state.latestNotificationId || null,
      }, true);
      state.latestNotificationId = Math.max(
        state.latestNotificationId,
        Number(result?.latestNotificationId || 0),
      );
      const pending = Array.isArray(state.booking?.bookings)
        ? state.booking.bookings.filter((booking) => booking.status === 'pending').length
        : state.pendingCount;
      renderBookingPendingBadge(Number(result?.unreadCount || 0), pending, state.accessiblePendingCount);
      return true;
    } catch (error) {
      console.warn('booking notification cursor update failed', error);
      return false;
    }
  }

  function startBookingBadgeSync() {
    if (window.NativeAdminWorkbench) return Promise.resolve(false);
    if (window.BusinessWorkspace?.allows('booking') === false || isBackgroundE2ERunner()) return Promise.resolve(false);
    if (state.badgeStartPromise) return state.badgeStartPromise;
    state.badgeStartPromise = (async () => {
      try {
        await context();
        setupRealtime();
        return await refreshBookingBadge();
      } catch (error) {
        console.warn('booking nav badge sync unavailable', error);
        return false;
      } finally {
        state.badgeStartPromise = null;
      }
    })();
    return state.badgeStartPromise;
  }

  async function requestFunction(name, action, payload = {}, write = false, expectedScope) {
    const { config, idToken } = await context();
    if (expectedScope && ((window.NativeAdminWorkbench || null) !== (expectedScope.native || null) ||
      window.BusinessContext?.generation !== expectedScope.generation ||
      config.business !== expectedScope.business || idToken !== expectedScope.idToken ||
      (action === 'admin.booking.technician-leave.calendar' && (
        (window.BusinessContext?.slug && config.business !== window.BusinessContext.slug) ||
        window.BusinessWorkspace?.allowsTechnicianCalendar?.(config.business) !== true)) ||
      window.BusinessWorkspace?.allows('booking') === false)) {
      throw clientError('BUSINESS_FORBIDDEN', '登入商家或預約權限已變更，請重新讀取。',403);
    }
    if (window.NativeAdminWorkbench) {
      // Closed settings do not publish prices. Keep the regular quote and
      // price-version proof on all open-catalog or operational calls.
      const draftOps = action === 'admin.booking.services.batch' ? payload.operations
        : action === 'admin.booking.service.save' ? [{...payload,op:payload.serviceId?'update':'create'}]
        : action === 'admin.booking.service.delete' ? [{...payload,op:'delete'}] : [];
      const settingsOnly = parkedBooking() && (action === 'admin.booking.service.discard-draft' || (draftOps?.length > 0 && draftOps.every(op =>
        op.op === 'create' || state.catalog.services.some(service => service.serviceId === op.serviceId && editableService(service,op.op==='delete')))));
      const prepared = config.pricePublishing === true && !settingsOnly
        ? window.BookingPricePublishing.payload(config, payload, state.catalog.services) : payload;
      return window.NativeAdminWorkbench.request(action, prepared);
    }
    const endpoint = `${String(config.supabaseUrl || '').replace(/\/$/, '')}/functions/v1/${name}`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), write ? 30000 : 15000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', apikey: String(config.supabasePublishableKey || '') },
        body: JSON.stringify({ ...(config.pricePublishing === true ? window.BookingPricePublishing.payload(config, payload, state.catalog.services) : payload), action, clientType: 'admin', idToken }),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { throw clientError(write ? 'API_RESPONSE_UNCERTAIN' : 'API_RESPONSE_ERROR', '預約服務回傳格式不正確。',response.status); }
      if (!response.ok || data?.ok !== true) throw clientError(String(data?.error?.code || 'API_ERROR'), String(data?.error?.message || '預約服務拒絕此操作。'),response.status);
      return data.data || {};
    } catch (error) {
      // DOMException.code is a legacy number, not a booking API error code.
      if (typeof error?.code === 'string' && error.code) throw error;
      if (controller.signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw write
          ? clientError('API_RESPONSE_UNCERTAIN', '預約服務回應逾時，請先重新整理確認是否已完成，再決定是否重試。')
          : clientError('BOOKING_READ_TIMEOUT', bookingReadTimeoutMessage);
      }
      throw clientError(write ? 'API_RESPONSE_UNCERTAIN' : 'NETWORK_ERROR', write ? '無法確認操作是否已送達；請先更新資料確認。' : '目前無法連線預約服務。');
    } finally { window.clearTimeout(timer); }
  }

  const bookingReadTimeoutMessage = '預約資料讀取逾時，請重新整理後再試。';
  const bookingRequest = (action, payload = {}, write = false) => requestFunction('booking-api', action, payload, write);
  const manageRequest = (action, payload = {}, write = false) => {
    if(write&&!canEditServiceCatalog()&&/^admin\.booking\.(?:type\.|services?\.|price\.)/.test(action))
      return Promise.reject(clientError('OPERATOR_ACTION_FORBIDDEN','目前沒有管理預約項目的權限。'));
    return requestFunction('booking-admin-api', action, payload, write);
  };
  const operationsRequest = (action, payload = {}, write = false) => requestFunction('booking-admin-operations', action, payload, write);
  const contactRequest = (action, payload = {}) => requestFunction('booking-contact-api', action, payload, false);
  const groupDetailsRequest = (action, payload = {}) => requestFunction('booking-group-details-api', action, payload, false);
  const resourceRequest = (action, payload = {}) => requestFunction('booking-group-api', action, payload, false);
  window.MemberAdminBookingDayCopy = Object.freeze({
    load(date) {
      const native = window.NativeAdminWorkbench;
      if (window.BusinessWorkspace?.allows('booking') === false || (native && window.BusinessWorkspace?.allows('booking') !== true))
        return Promise.reject(clientError('FEATURE_DISABLED', '目前沒有預約資料的查看權限。'));
      if (native) return native.request('admin.booking.calendar.day-copy', { date });
      const session = window.MemberAdminSession?.get?.();
      if (!session?.idToken) return Promise.reject(clientError('AUTH_REQUIRED', '請重新登入管理端。'));
      return requestFunction('booking-api', 'admin.booking.calendar.day-copy', { date }, false, {
        generation: window.BusinessContext?.generation, business: session.config?.business, idToken: session.idToken,
      });
    },
  });
  window.MemberAdminBookingLegacyClosures = Object.freeze({
    list: (business) => manageRequest('admin.booking.legacy-closures.list', { business }),
    archive: (business, calendarItemId, expectedUpdatedAt) =>
      manageRequest('admin.booking.legacy-closures.archive', { business, calendarItemId, expectedUpdatedAt }, true),
  });
  window.MemberAdminBookingTechnicianLeave = Object.freeze({
    async load({ business, startDate, endDate, scope }) {
      if (window.BusinessWorkspace?.allows?.('booking') === false) throw clientError('FEATURE_DISABLED', '預約功能未開啟。');
      if (scope !== undefined && scope !== 'primary' && scope !== 'activity-exclusive')
        throw clientError('INVALID_TECHNICIAN_LEAVE_SCOPE', '無法確認技師休假範圍。');
      const generation = window.BusinessContext?.generation;
      const native = window.NativeAdminWorkbench;
      const session = window.MemberAdminSession?.get?.() || await window.MemberAdminSession?.wait?.();
      if (!business || !session?.idToken || business !== session.config?.business ||
          (window.BusinessContext?.slug && business !== window.BusinessContext.slug))
        throw clientError('BUSINESS_FORBIDDEN', '已切換商家，請重新載入。');
      return requestFunction('booking-admin-api', 'admin.booking.technician-leave.calendar',
        { business, startDate, endDate, ...(scope ? {scope} : {}) }, false,
        { generation, native, business, idToken: session.idToken });
    },
  });
  function clientError(code, message, status) { const error = new Error(message); error.code = code; if(Number.isInteger(status))error.status=status; return error; }

  function isBackgroundE2ERunner() {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('e2eBackgroundRunner') === '1' && Boolean(params.get('e2eRunId'));
    } catch {
      return false;
    }
  }

  function catalogProjection(catalog) {
    return {
      serviceTypes: Array.isArray(catalog.serviceTypes) ? catalog.serviceTypes : [],
      services: Array.isArray(catalog.services) ? catalog.services : [],
      pointCards: Array.isArray(catalog.pointCards) ? catalog.pointCards : [],
      pendingServiceRemovals: Array.isArray(catalog.pendingServiceRemovals) ? catalog.pendingServiceRemovals : [],
      pendingServiceEdits: Array.isArray(catalog.pendingServiceEdits) ? catalog.pendingServiceEdits : [],
      pendingTypeRemovals: Array.isArray(catalog.pendingServiceTypeRemovals) ? catalog.pendingServiceTypeRemovals : [],
    };
  }

  function technicianPanelVisible() {
    return els.technicianPanel && !els.technicianPanel.hidden && !els.technicianPanel.classList.contains('hidden');
  }

  function refreshCatalogOrBooking(showSuccess) {
    return technicianPanelVisible() ? refreshTechnicianCatalog() : refreshAll(showSuccess);
  }

  function clearCatalogPriceRefresh() {
    window.clearTimeout(state.priceRefreshTimer);
    state.priceRefreshTimer = null;
  }

  function scheduleCatalogPriceRefresh(catalog, services) {
    clearCatalogPriceRefresh();
    if (state.config?.pricePublishing !== true) return;
    const times = services.map(service => Date.parse(service.nextPriceAt || '')).filter(Number.isFinite);
    if (!times.length) return;
    const scope = window.BusinessContext?.generation;
    const delay = Math.max(1000, Math.min(2147483647, Math.min(...times) - (Date.parse(catalog.serverNow || '') || Date.now()) + 150));
    // timer-policy: deadline; reason=read new catalog prices at the earliest server activation time; cleanup=next catalog, revoked grant or page unload; test=booking_item_price_publishing.test.js
    state.priceRefreshTimer = window.setTimeout(() => {
      state.priceRefreshTimer = null;
      if (scope !== window.BusinessContext?.generation || window.BusinessWorkspace?.allows('booking') === false) return;
      if (technicianPanelVisible() || !els.bookingPanel?.classList.contains('hidden')) return refreshCatalogOrBooking(false);
    }, delay);
  }

  async function refreshTechnicianCatalog() {
    if (!technicianPanelVisible() || !canConfigureBooking()) return false;
    const parked=parkedBooking();
    const revision = ++state.catalogRevision;
    const scope = window.BusinessContext?.generation;
    const status = els.technicianCatalogStatus;
    if (status) status.textContent = '同步預約項目中…';
    try {
      const catalog = await manageRequest('admin.booking.manage.bootstrap');
      if (scope !== window.BusinessContext?.generation || !canConfigureBooking() || parked!==parkedBooking() || revision < state.acceptedCatalogRevision) {
        if (status && scope === window.BusinessContext?.generation && revision < state.acceptedCatalogRevision) status.textContent = '已同步預約項目';
        return false;
      }
      const firstCatalog = state.acceptedCatalogRevision === 0;
      state.acceptedCatalogRevision = revision;
      const next = catalogProjection(catalog);
      const changed = firstCatalog || JSON.stringify(state.catalog) !== JSON.stringify(next);
      state.catalog = next;
      if (!parked) scheduleCatalogPriceRefresh(catalog, next.services);
      state.selected = new Set([...state.selected].filter(id => next.services.some(service => service.serviceId === id)));
      syncTypeRewardCards();
      if (changed) {
        if (!parked) window.dispatchEvent(new CustomEvent('member-admin:booking-services-updated', { detail: { services: next.services } }));
        renderTypes();
        renderServices();
        renderStats();
      } else updateBatchButtons();
      if (status) status.textContent = '已同步預約項目';
      if (!parked) setupRealtime();
      return true;
    } catch (error) {
      if (status && revision >= state.acceptedCatalogRevision && scope === window.BusinessContext?.generation) status.textContent = error?.message || '預約項目同步失敗。';
      return false;
    }
  }

  async function refreshAll(showSuccess, markNotificationsRead = false) {
    if (!canConfigureBooking()) return false;
    const parked = parkedBooking();
    const native = Boolean(window.NativeAdminWorkbench);
    if (state.loading) {
      state.refreshQueued = true;
      state.refreshQueuedShowSuccess = state.refreshQueuedShowSuccess || Boolean(showSuccess);
      return false;
    }
    state.loading = true;
    if (rootBookingQueueVisible()) void refreshRootQueue();
    const catalogRevision = ++state.catalogRevision;
    const cancelRevision = state.pendingCancelRevision;
    const scope = window.BusinessContext?.generation;
    const finishPending = showSuccess ? window.AdminBookingUX?.begin?.() : null;
    els.bookingAdminPhoneCreateButton.disabled = true;
    setSyncStatus('同步預約資料中…');
    try {
      const [booking, catalog, resources] = await Promise.all([
        native
          ? bookingRiskRequest('get',{}).then(noShowRisk => ({ noShowRisk })).catch(error => {
              if ([401,403].includes(error?.status) || !window.NativeAdminWorkbench?.getSession()) throw error;
              return { riskError:error };
            })
          : bookingRequest('admin.booking.bootstrap',{bookingId:new URLSearchParams(window.location.search).get('bookingId') || ''}),
        manageRequest('admin.booking.manage.bootstrap'),
        resourceRequest('admin.booking.resources.bootstrap'),
      ]);
      const rawBookings = Array.isArray(booking.bookings) ? booking.bookings : [];
      const bookingIds = rawBookings.map((item) => String(item.bookingId || '')).filter(Boolean);
      const [contactData, groupData] = bookingIds.length && !window.NativeAdminWorkbench
        ? await Promise.all([
            contactRequest('admin.booking.contacts', { bookingIds }),
            groupDetailsRequest('admin.booking.group.details', { bookingIds }),
          ])
        : [{ contacts: [] }, { bookingGroups: {} }];
      const contacts = Array.isArray(contactData.contacts) ? contactData.contacts : [];
      const contactsById = new Map(contacts.map((item) => [String(item.bookingId || ''), item]));
      const bookings = rawBookings.map((item) => ({
        ...item,
        ...(contactsById.get(String(item.bookingId || '')) || {}),
      }));
      const nextBooking = {
        noShowRisk: booking.riskError ? state.booking.noShowRisk : booking.noShowRisk,
        frontdeskConflictPolicy: booking.frontdeskConflictPolicy || {},
        rejectionSettings: booking.rejectionSettings || null,
        rootRejectionReasons: native ? state.booking.rootRejectionReasons || [] : [],
        settings: { ...(booking.settings || {}), ...(catalog.settings || {}), ...(resources.settings || {}) },
        bookings,
        groups: groupData?.bookingGroups && typeof groupData.bookingGroups === 'object' ? groupData.bookingGroups : {},
        technicians: Array.isArray(resources.technicians) ? resources.technicians : [],
        primaryTechnicianId: String(resources.settings?.primaryTechnicianId ?? groupData?.primaryTechnicianId ?? booking.settings?.primaryTechnicianId ?? ''),
      };
      if (scope !== window.BusinessContext?.generation || !canConfigureBooking() || parked!==parkedBooking() ||
          cancelRevision !== state.pendingCancelRevision) return false;
      if (native) nextBooking.bookings = state.booking.bookings;
      const acceptCatalog = catalogRevision >= state.acceptedCatalogRevision;
      if (acceptCatalog) state.acceptedCatalogRevision = catalogRevision;
      const nextCatalog = acceptCatalog ? catalogProjection(catalog) : state.catalog;
      const nextSelected = new Set([...state.selected].filter((id) => nextCatalog.services.some((service) => service.serviceId === id)));
      const settingsChanged = JSON.stringify(state.booking.settings || {}) !== JSON.stringify(nextBooking.settings || {});
      const bookingDataChanged = JSON.stringify({
        bookings: state.booking.bookings || [],
        rootRejectionReasons: state.booking.rootRejectionReasons || [],
        groups: state.booking.groups || {},
        technicians: state.booking.technicians || [],
        primaryTechnicianId: state.booking.primaryTechnicianId || '',
      }) !== JSON.stringify({
        bookings: nextBooking.bookings,
        rootRejectionReasons: nextBooking.rootRejectionReasons,
        groups: nextBooking.groups,
        technicians: nextBooking.technicians,
        primaryTechnicianId: nextBooking.primaryTechnicianId,
      });
      const catalogChanged = JSON.stringify(state.catalog || {}) !== JSON.stringify(nextCatalog);
      const selectionChanged = [...state.selected].sort().join('|') !== [...nextSelected].sort().join('|');

      if(state.booking.settings?.frontdeskCopySettingAvailable!==nextBooking.settings.frontdeskCopySettingAvailable||
         state.booking.settings?.appendFrontdeskCopyLink!==nextBooking.settings.appendFrontdeskCopyLink)
        window.BookingCopyText?.invalidateFrontdesk?.();
      state.booking = nextBooking;
      if (!booking.riskError) renderRiskSettings();
      state.catalog = nextCatalog;
      syncTypeRewardCards();
      if (acceptCatalog && !parked) scheduleCatalogPriceRefresh(catalog, nextCatalog.services);

      state.selected = nextSelected;
      if (catalogChanged && !parked) {
        window.dispatchEvent(new CustomEvent('member-admin:booking-services-updated', {
          detail: { services: nextCatalog.services },
        }));
      }

      // Keep stable DOM for sections whose server data did not change. Replacing
      // every list on each realtime event caused visible jumps and also reset
      // in-progress settings inputs while a booking update was syncing.
      if (settingsChanged) renderSettings();
      if (catalogChanged) renderTypes();
      if (catalogChanged || selectionChanged) renderServices();
      if (bookingDataChanged || catalogChanged) renderStats();
      if (bookingDataChanged) {
        renderBookings();
        if (!window.NativeAdminWorkbench) publishOperationalBookingSnapshot();
      }
      updateNoShowButtons();
      if (!parked) setupRealtime();
      if (markNotificationsRead && !window.NativeAdminWorkbench && !els.bookingPanel?.classList.contains('hidden')) {
        await markBookingNotificationsRead();
      }
      if (!native && els.bookingAdminQueueMessage?.textContent === bookingReadTimeoutMessage) {
        clearMessage(els.bookingAdminQueueMessage);
      }
      if (booking.riskError) setSyncStatus('預約資料已更新；爽約與預約限制暫時無法讀取。',true);
      else setSyncStatus(showSuccess ? '預約資料已更新' : `已同步 · ${new Date().toLocaleTimeString('zh-Hant-TW', { hour: '2-digit', minute: '2-digit' })}`);
      if (!parked && scope === window.BusinessContext?.generation && canConfigureBooking() &&
          (!native || (rootPendingQueueAllowed() && window.NativeAdminWorkbench.getSession()))) {
        els.bookingAdminPhoneCreateButton.disabled = false;
      }
    } catch (error) {
      if (scope !== window.BusinessContext?.generation || !canConfigureBooking() || parked!==parkedBooking() ||
          cancelRevision !== state.pendingCancelRevision) return false;
      setSyncStatus(error?.message || '預約資料同步失敗', true);
      if (!native) showMessage(els.bookingAdminQueueMessage, error?.message || '預約資料同步失敗', 'error');
    } finally {
      state.loading = false;
      finishPending?.();
      if (state.refreshQueued) {
        const queuedShowSuccess = state.refreshQueuedShowSuccess;
        state.refreshQueued = false;
        state.refreshQueuedShowSuccess = false;
        window.setTimeout(() => { refreshAll(queuedShowSuccess); }, 0);
      }
    }
    return true;
  }
  function publishOperationalBookingSnapshot() {
    const bookings = (state.booking.bookings || []).map((booking) => ({
      bookingId: String(booking.bookingId || ''),
      bookingDate: String(booking.bookingDate || ''),
      startTime: String(booking.startTime || '').slice(0, 5),
      endTime: String(booking.endTime || '').slice(0, 5),
      status: String(booking.status || ''),
      memberDisplayName: String(booking.memberDisplayName || ''),
      memberCode: String(booking.memberCode || ''),
      technicianName: String(booking.technicianName || ''),
      partySize: Math.max(1, Number(booking.partySize || 1)),
      // The calendar only marks live requests. Keep reviewed timestamps on the source record.
      cancellationRequestedAt: booking.cancellationReviewedAt ? null : booking.cancellationRequestedAt || null,
      updatedAt: String(booking.updatedAt || ''),
    })).filter((booking) => booking.bookingId && booking.bookingDate);
    window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot', { detail: { bookings } }));
  }

  function handleOperationalSnapshotRequest() {
    // The root queue is limited to pending confirmations. Its customers
    // must not populate the merchant's operational calendar.
    if (window.NativeAdminWorkbench || window.BusinessWorkspace?.allows('booking') === false) return;
    if (state.booking.bookings.length) publishOperationalBookingSnapshot();
    if (state.loading) {
      state.refreshQueued = true;
      return;
    }
    refreshAll(false);
  }

  function handleOperationalBookingFocus(event) {
    const bookingId = String(event?.detail?.bookingId || '');
    if (!bookingId) return;
    setSubtab('queue');
    setQueueMode('standard');
    setFilter('all');
    window.requestAnimationFrame(() => {
      const card = Array.from(els.bookingAdminQueue.querySelectorAll('[data-booking-id]'))
        .find((item) => String(item.dataset.bookingId || '') === bookingId);
      if (!card) return;
      els.bookingAdminQueue.querySelectorAll('.is-calendar-target').forEach((item) => item.classList.remove('is-calendar-target'));
      card.open = true;
      card.classList.add('is-calendar-target');
      card.tabIndex = -1;
      try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
      try { card.focus({ preventScroll: true }); } catch (_) { card.focus(); }
      window.setTimeout(() => card.classList.remove('is-calendar-target'), 3600);
    });
  }

  function renderAll() { renderSettings(); renderTypes(); renderServices(); renderStats(); renderBookings(); }
  function currentSettingsSignature() {
    return {
      fields: SETTINGS_INPUT_IDS.map((id) => {
        const input = els[id];
        return input?.type === 'checkbox' ? Boolean(input.checked) : String(input?.value || '');
      }),
      locations: window.TicketLocationEditors?.snapshot?.get?.() || [],
    };
  }
  function compareSettingsSignature(signature) {
    const fields=signature.fields.filter((_,index)=>
      (canConfigureSnapshot()||SETTINGS_INPUT_IDS[index]!=='bookingAdminSnapshotLocationRequired')&&
      (state.booking.settings?.frontdeskCopySettingAvailable===true||SETTINGS_INPUT_IDS[index]!=='bookingAdminAppendFrontdeskCopyLink'));
    return JSON.stringify(canConfigureSnapshot()?{fields,locations:signature.locations}:fields);
  }
  function updateSettingsDraft() {
    if (state.settingsBaseline === null || !els.bookingAdminDraftStatus) return;
    state.settingsDirty = compareSettingsSignature(currentSettingsSignature()) !== compareSettingsSignature(state.settingsBaseline);
    els.bookingAdminDiscardSettingsButton.disabled = state.busy || !state.settingsDirty;
    if (!state.busy) {
      const serverVersion = String(state.booking.settings?.updatedAt || '');
      els.bookingAdminDraftStatus.textContent = state.settingsDirty
        ? (serverVersion !== state.settingsDraftVersion
          ? '設定已有更新；本頁草稿已保留。請先記下變更並重新載入，避免覆寫他人修改。'
          : '有未儲存的變更，離開前請儲存或還原。')
        : '目前設定已載入，尚未修改。';
    }
  }
  function currentMessagesSignature() {
    return JSON.stringify(MESSAGE_INPUT_IDS.map((id) => String(els[id]?.value || '')));
  }

  function renderMessageLengths() {
    for (const [id, max] of [['bookingAdminNotice', 2000], ['bookingAdminOnsiteEditMessage', 400], ['bookingAdminPendingMessage', 400], ['bookingAdminReminderMessage', 400]]) {
      const output = document.getElementById(id + 'Count');
      if (!output || !els[id]) continue;
      output.textContent = String(els[id].value || '').length.toLocaleString('zh-TW') + ' / ' + max.toLocaleString('zh-TW') + ' 字';
    }
  }

  function updateMessagesDraft() {
    renderMessageLengths();
    if (state.messagesBaseline === null || !els.bookingAdminMessagesDraftStatus) return;
    state.messagesDirty = currentMessagesSignature() !== state.messagesBaseline;
    els.bookingAdminMessagesDiscard.disabled = state.messagesSaving || !state.messagesDirty;
    els.bookingAdminMessagesSave.disabled = state.messagesSaving || !state.messagesDirty;
    const serverVersion = String(state.booking.settings?.updatedAt || '');
    els.bookingAdminMessagesDraftStatus.textContent = state.messagesSaving
      ? '正在儲存全部訊息…'
      : state.messagesDirty
        ? (serverVersion !== state.messagesDraftVersion
          ? '設定已有更新；草稿已保留。請先核對最新資料，再重新修改。'
          : '四項訊息有未儲存的修改。')
        : '訊息已同步，目前沒有未儲存的變更。';
  }

  function renderMessages(force = false) {
    if (state.messagesDirty && !force) {
      updateMessagesDraft();
      return;
    }
    const settings = state.booking.settings || {};
    els.bookingAdminNotice.value = String(settings.bookingNotice || '');
    els.bookingAdminOnsiteEditMessage.value = String(settings.onsiteEditMessage || '此預約已超過線上可修改時間，請至現場洽詢修改預約。');
    els.bookingAdminPendingMessage.value = String(settings.pendingMessage || '我們已收到您的預約申請，請等待管理員確認；確認後會再透過 LINE 通知您。');
    els.bookingAdminReminderMessage.value = String(settings.reminderMessage || '請準時到場；如需調整請至預約頁操作。');
    state.messagesBaseline = currentMessagesSignature();
    state.messagesDraftVersion = String(settings.updatedAt || '');
    state.messagesDirty = false;
    renderPendingMessagePreview();
    renderReminderMessagePreview();
    updateMessagesDraft();
  }

  function renderLineNotificationPreview(output, lines) {
    // Separate DOM rows avoid copying/rendering escaped newline markers as
    // visible backslashes. textContent also keeps administrator text inert.
    output.textContent = '';
    for (const line of lines) {
      const row = document.createElement('span');
      row.className = 'booking-admin-message-preview-line';
      row.textContent = line;
      output.appendChild(row);
    }
  }

  function renderPendingMessagePreview() {
    const message = String(els.bookingAdminPendingMessage.value || '').replace(/\r\n?/g, '\n').trim();
    const example = [
      '【預約申請】',
      '狀態：等待管理員確認預約',
      '日期：2026/12/12',
      '時段：2026/12/12 11:30–2026/12/12 12:40（台北時間）',
      '預約人：示意會員',
      '預約人數：1 位',
      '預約編號：示意編號',
      ...message.split('\n').filter(Boolean).map((line, index) => (index === 0 ? '提醒事項：' : '') + line),
    ];
    renderLineNotificationPreview(els.bookingAdminPendingMessagePreview, example);
  }
  function renderReminderMessagePreview() {
    const message = String(els.bookingAdminReminderMessage.value || '').replace(/\r\n?/g, '\n').trim();
    const example = [
      '【預約提醒】',
      ...message.split('\n').filter(Boolean).map((line, index) => (index === 0 ? '提醒事項：' : '') + line),
      '日期：2026/12/12',
      '預約人：陳先生',
      '營業日：2026/12/12',
      '時段：2026/12/12 11:30–2026/12/12 12:40（台北時間）',
      '電話：09********',
      '預約人數：1 位',
      '',
      '第一位預約',
      '預約項目：示意服務',
      '個別時間：70 分鐘',
      '個別金額：NT$1,000',
      '預約技師：示意技師',
    ];
    renderLineNotificationPreview(els.bookingAdminReminderMessagePreview, example);
  }
  function renderSettings(force = false) {
    const settings = state.booking.settings || {};
    renderMessages();
    renderRiskSettings();
    for (const field of els.bookingAdminSettingsForm.querySelectorAll('[data-legacy-booking-hours]')) {
      field.hidden = settings.technicianHoursEnabled === true;
      field.classList.toggle('hidden', field.hidden);
      for(const input of field.querySelectorAll('input'))input.disabled=field.hidden;
    }
    const copySection=document.getElementById('bookingAdminFrontdeskCopySetting');
    const copyInput=els.bookingAdminAppendFrontdeskCopyLink;
    const copyAvailable=settings.frontdeskCopySettingAvailable===true;
    if(copySection){
      const wasHidden=copySection.hidden;
      copySection.hidden=!copyAvailable;
      copySection.classList.toggle('hidden',!copyAvailable);
      copyInput.disabled=!copyAvailable;
      // A change in feature availability discards only this now-inapplicable
      // draft field; other settings remain exactly as the administrator entered.
      if(!copyAvailable||wasHidden||!state.settingsDirty||force){
        copyInput.checked=copyAvailable&&settings.appendFrontdeskCopyLink!==false;
        if(state.settingsBaseline&&(wasHidden||!copyAvailable))
          state.settingsBaseline.fields[SETTINGS_INPUT_IDS.indexOf('bookingAdminAppendFrontdeskCopyLink')]=copyInput.checked;
      }
    }
    const badge=document.getElementById('bookingAdminHoursSourceBadge');
    if(badge)badge.textContent=settings.technicianHoursEnabled===true?'依技師班表':'每日共用';
    if (state.settingsDirty && !force) {
      if(settings.technicianHoursEnabled===true)renderHoursPreview();
      updateSettingsDraft();
      return;
    }
    els.bookingAdminAllowMemberBookingEdit.checked = settings.allowMemberBookingEdit !== false;
    els.bookingAdminReceiptReviewEnabled.checked = settings.bookingReceiptReviewEnabled !== false;
    els.bookingAdminStartTime.value = String(settings.workStartTime || '09:00');
    els.bookingAdminEndTime.value = String(settings.workEndTime || '17:00');
    els.bookingAdminSlotInterval.value = String(Number(settings.slotIntervalMinutes || 30));
    els.bookingAdminAdvanceDays.value = String(Number(settings.minAdvanceDays || 0));
    els.bookingAdminMaxAdvanceDays.value = String(Number(settings.maxAdvanceDays || 0));
    els.bookingAdminMaxAdvanceMonths.value = settings.maxAdvanceMonths == null ? '' : String(settings.maxAdvanceMonths);
    els.bookingAdminPendingBookingLimit.value = String(Number(settings.pendingBookingLimit ?? 0));
    els.bookingAdminPhoneNumber.value = String(settings.phoneBookingNumber || '');
    els.bookingAdminStoreServiceName.value = String(settings.storeServiceName || '店內服務');
    els.bookingAdminStoreServiceMinutes.value = String(Number(settings.storeServiceMinutes || 10));
    const snapshotHint=document.getElementById('bookingAdminSnapshotPreactivation');
    if(snapshotHint) snapshotHint.hidden=settings.snapshotLocationPreactivation!==true;
    els.bookingAdminSnapshotLocationRequired.checked = settings.snapshotLocationRequired === true;
    window.TicketLocationEditors?.snapshot?.set(Array.isArray(settings.snapshotLocations) ? settings.snapshotLocations : []);
    renderHoursPreview();
    state.settingsBaseline = currentSettingsSignature();
    state.settingsDraftVersion = String(settings.updatedAt || '');
    state.settingsDirty = false;
    updateSettingsDraft();
  }
  function renderHoursPreview() {
    if (state.booking.settings?.technicianHoursEnabled === true) {
      const hours=state.booking.settings.rosterHours;
      const source=hours?.source==='primary'?'活動專屬技師班表':'所有可服務技師班表';
      const range=hours?.startTime&&hours?.endTime
        ? `${hours.startTime}～${hours.endsNextDay?'隔日 ':''}${hours.endTime}`
        : '尚未設定可預約班表';
      els.bookingAdminHoursPreview.textContent = `${source}：${range}。實際時段仍依上班、休假與已有預約判斷。可到「技師」調整班表。`;
      return;
    }
    const start = els.bookingAdminStartTime.value;
    const end = els.bookingAdminEndTime.value;
    const step = Number(els.bookingAdminSlotInterval.value);
    const valid = /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && start !== end
      && [start, end].every((time) => Number(time.slice(0, 2)) < 24 && Number(time.slice(3)) < 60 && Number(time.slice(3)) % 5 === 0)
      && Number.isInteger(step) && step >= 5 && step <= 120 && step % 5 === 0;
    if (!valid) { els.bookingAdminHoursPreview.textContent = '請輸入不同的開始／結束時間，以及 5–120 分鐘的切分間隔。'; return; }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const next = new Date(`${today}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const overnight = end < start;
    const opening = Number(start.slice(0, 2)) * 60 + Number(start.slice(3));
    const closing = Number(end.slice(0, 2)) * 60 + Number(end.slice(3)) + (overnight ? 1440 : 0);
    const first = Array.from({ length: Math.min(4, Math.ceil((closing - opening) / step)) }, (_, index) => {
      const minute = (opening + index * step) % 1440;
      return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    });
    const extraMinutes = Number(state.booking.settings?.maxEndOverrunMinutes ?? 0);
    const completionHint = Number.isInteger(extraMinutes) && extraMinutes > 0 && extraMinutes <= 1439
      ? `服務最多可在結束工作時間後 ${extraMinutes} 分鐘完成，預約開始時間仍須早於結束工作時間。`
      : '服務必須在結束工作時間前完成。';
    els.bookingAdminHoursPreview.textContent = `${today} 營業班次：${today} ${start} → ${overnight ? next.toISOString().slice(0, 10) : today} ${end}。切分起點：${first.join('、')}${closing - opening > step * 4 ? '…' : ''}。${completionHint}`;
  }
  function renderStats() {
    const bookings = state.booking.bookings || [];
    const pending = bookings.filter((booking) => booking.status === 'pending').length;
    els.bookingAdminServiceCount.textContent = String(state.catalog.services.length);
    renderBookingPendingBadge(state.unreadCount, pending, state.accessiblePendingCount);
    if(!window.NativeAdminWorkbench)els.bookingAdminConfirmedCount.textContent = String(bookings.filter((booking) => booking.status === 'confirmed').length);
  }

  // Draft permutations are display-only until one explicit save.
  function typeOrderChanged() {
    return Array.isArray(state.typeOrderDraftIds) && Array.isArray(state.typeOrderBaseRows)
      && state.typeOrderDraftIds.join('|') !== state.typeOrderBaseRows.map((row) => row.id).join('|');
  }

  function typeOrderConflict() {
    if (!typeOrderChanged()) return false;
    const server = (state.catalog.serviceTypes || []).map((type) => ({
      id: type.id, updatedAt: type.updatedAt || '',
    }));
    return JSON.stringify(server) !== JSON.stringify(state.typeOrderBaseRows);
  }

  function typeOrderRows() {
    const server = state.catalog.serviceTypes || [];
    if (!typeOrderChanged()) return server;
    const byId = new Map(server.map((type) => [type.id, type]));
    const ordered = state.typeOrderDraftIds.map((id) => byId.get(id)).filter(Boolean);
    const stagedIds = new Set(state.typeOrderDraftIds);
    return ordered.concat(server.filter((type) => !stagedIds.has(type.id)));
  }

  function updateTypeOrderDraftStatus() {
    const dirty = typeOrderChanged();
    const conflict = typeOrderConflict();
    els.bookingAdminDiscardTypeOrderButton.disabled = state.busy || !dirty;
    els.bookingAdminSaveTypeOrderButton.disabled = state.busy || !dirty || conflict;
    els.bookingAdminSaveTypeOrderButton.textContent = state.busy ? '儲存中…' : '儲存排序';
    els.bookingAdminTypeOrderStatus.textContent = conflict
      ? '排序草稿已保留，但項目類別或版本已有變更。請先還原排序再重新調整，以免覆蓋其他管理員的修改。'
      : parkedBooking() ? (dirty ? '有未儲存的變更；按「儲存排序」可先保存，開通預約後才套用。' : '此順序可先儲存，開通預約後才套用。')
        : dirty ? '有未儲存的排序變更；可繼續上下移，完成後按「儲存排序」才會同步至管理端與會員端。'
          : '目前排序已儲存。上下移只調整本頁草稿，按「儲存排序」後才會正式套用。';
  }

  let previousServiceCatalogAccess;
  function syncServiceCatalogAccess(){
    const allowed=canEditServiceCatalog();
    if(!els.bookingAdminServicesPanel||previousServiceCatalogAccess===allowed)return;
    previousServiceCatalogAccess=allowed;
    for(const control of [
      els.bookingAdminNewTypeButton,
      els.bookingAdminNewServiceButton?.closest('.booking-admin-service-actions'),
      els.bookingAdminTypeOrderStatus?.closest('.booking-admin-type-order-footer'),
    ])if(control){control.hidden=!allowed;control.classList.toggle('hidden',!allowed);}
    if(!allowed){
      state.selected.clear();
      state.typeOrderDraftIds=null;
      state.typeOrderBaseRows=null;
      if(els.bookingAdminCrudModal?.dataset.serviceCatalogEditor==='true')closeModal(true);
      window.BookingPriceEditor?.closeForAccessRevocation?.();
      clearMessage(els.bookingAdminTypeMessage);
      clearMessage(els.bookingAdminServiceMessage);
    }
    renderTypes();renderServices();
  }

  function renderTypes() {
    if (!els.bookingAdminTypeList) return;
    const rows = typeOrderRows();
    els.bookingAdminTypeList.replaceChildren();
    els.bookingAdminTypeEmpty.classList.toggle('hidden', rows.length > 0);
    rows.forEach((type, index) => {
      const row = document.createElement('div');
      row.className = 'booking-admin-service-row';
      row.style.cursor = 'default';
      const content = document.createElement('span');
      const title = document.createElement('strong'); title.textContent = type.name;
      const small = document.createElement('small'); small.textContent = [type.rewardMinutesPerPoint && type.rewardPointCardId ? `完成服務每 ${type.rewardMinutesPerPoint} 分鐘 → ${type.rewardPointCardTitle || '指定集點卡'} +1 點` : '未設定完成服務自動集點'].join(' · ');
      content.append(title, small);
      if(!canEditServiceCatalog()){row.append(content);els.bookingAdminTypeList.appendChild(row);return;}
      const actions = document.createElement('span'); actions.className = 'booking-admin-actions'; actions.style.margin = '0';
      actions.classList.add('booking-admin-type-actions');
      const moveControls = document.createElement('span');
      moveControls.className = 'booking-admin-type-move';
      const moveUp = actionButton('上移', 'button button-outline', () => reorderType(index, -1));
      const moveDown = actionButton('下移', 'button button-outline', () => reorderType(index, 1));
      moveUp.disabled = index === 0;
      moveDown.disabled = index === rows.length - 1;
      moveUp.setAttribute('aria-label', `上移項目類型${type.name}`);
      moveDown.setAttribute('aria-label', `下移項目類型${type.name}`);
      moveControls.append(moveUp, moveDown);
      actions.append(moveControls, actionButton('修改', 'button button-outline', () => openTypeModal(type)), actionButton('刪除', 'button button-danger', () => deleteType(type)));
      row.append(content, actions); els.bookingAdminTypeList.appendChild(row);
    });
    renderPendingTypeRemovals();
    updateTypeOrderDraftStatus();
  }

  function renderPendingTypeRemovals() {
    const section = document.getElementById('bookingAdminPendingTypeRemovals');
    if (!section) return;
    const rows = parkedBooking() ? (state.catalog.pendingTypeRemovals || []) : [];
    const list = section.querySelector('.booking-admin-service-list');
    list.replaceChildren();
    section.hidden = rows.length === 0;
    for (const type of rows) {
      const row = document.createElement('div');
      row.className = 'booking-admin-service-row';
      const label = document.createElement('strong');
      label.textContent = type.name;
      const restore = actionButton('撤回移除', 'button button-outline', () =>
        runPageAction(els.bookingAdminTypeMessage, () => manageRequest('admin.booking.type.restore', {
          typeId: type.id, expectedUpdatedAt: type.updatedAt, requestId: crypto.randomUUID(),
        }, true)));
      restore.setAttribute('aria-label', '撤回移除項目類型' + type.name);
      row.append(label, restore);
      list.append(row);
    }
  }

  function reorderType(index, offset) {
    if(!canEditServiceCatalog())return;
    if (state.busy) return;
    const rows = typeOrderRows();
    const target = index + offset;
    if (!Number.isInteger(index) || !Number.isInteger(offset) || target < 0 || target >= rows.length) return;
    if (!state.typeOrderDraftIds) {
      state.typeOrderBaseRows = (state.catalog.serviceTypes || []).map((type) => ({
        id: type.id, updatedAt: type.updatedAt || '',
      }));
    }
    const ordered = rows.map((type) => type.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    state.typeOrderDraftIds = ordered;
    if (!typeOrderChanged()) {
      state.typeOrderDraftIds = null;
      state.typeOrderBaseRows = null;
    }
    clearMessage(els.bookingAdminTypeMessage);
    renderTypes();
  }

  function discardTypeOrder() {
    if (state.busy || !typeOrderChanged()) return;
    state.typeOrderDraftIds = null;
    state.typeOrderBaseRows = null;
    renderTypes();
    showMessage(els.bookingAdminTypeMessage, '已還原至目前儲存的排序，未儲存的移動已取消。', 'success');
  }

  async function saveTypeOrder() {
    if(!canEditServiceCatalog())return;
    if (state.busy || !typeOrderChanged()) return;
    if (typeOrderConflict()) {
      updateTypeOrderDraftStatus();
      return showMessage(els.bookingAdminTypeMessage, '項目類型已有更新，請先還原排序並重新調整。', 'error');
    }
    const baseline = new Map(state.typeOrderBaseRows.map((row) => [row.id, row.updatedAt]));
    const orderedIds = state.typeOrderDraftIds.slice();
    const typeOrders = orderedIds.map((id) => ({
      typeId: id, expectedUpdatedAt: baseline.get(id) || '',
    }));
    state.busy = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    clearMessage(els.bookingAdminTypeMessage);
    updateTypeOrderDraftStatus();
    try {
      const result = await manageRequest('admin.booking.type.reorder', { typeOrders }, true);
      if (result?.reordered !== true) {
        throw clientError('API_RESPONSE_UNCERTAIN', '儲存結果無法確認；請重新載入核對排序，不要直接重複提交。');
      }
      state.typeOrderDraftIds = null;
      state.typeOrderBaseRows = null;
      await refreshCatalogOrBooking(false);
      const matches = orderedIds.join('|') === (state.catalog.serviceTypes || []).map((row) => row.id).join('|');
      showMessage(els.bookingAdminTypeMessage, matches
        ? (parkedBooking() ? '順序已預先儲存；開通預約後才套用。' : '排序已儲存；管理端與會員端將依新順序顯示。')
        : '系統已收到排序設定，但重新載入的資料尚未核對成功，請重新整理確認。', matches ? 'success' : 'error');
    } catch (error) {
      if (error?.code === 'BOOKING_SERVICE_TYPE_ORDER_CONFLICT') await refreshCatalogOrBooking(false);
      const uncertain = error?.code === 'API_RESPONSE_UNCERTAIN';
      showMessage(els.bookingAdminTypeMessage, uncertain
        ? error.message
        : error?.message || '儲存失敗，未儲存排序草稿已保留。', 'error');
    } finally {
      state.busy = false;
      finishPending?.();
      renderTypes();
    }
  }

  // Group for display only: keep the API catalog, selection and edit state unchanged.
  function groupServicesByTypeAndPrice(services, serviceTypes) {
    const typeOrder = new Map(
      (Array.isArray(serviceTypes) ? serviceTypes : [])
        .map((type, index) => [String(type?.name || '').trim(), index])
        .filter(([name]) => Boolean(name))
    );
    const grouped = new Map();
    for (const service of Array.isArray(services) ? services : []) {
      const typeName = String(service?.serviceType || '').trim() || '未分類';
      if (!grouped.has(typeName)) grouped.set(typeName, []);
      grouped.get(typeName).push(service);
    }
    const price = (service) => {
      if (service?.priceAmount === null || service?.priceAmount === undefined || service?.priceAmount === '') {
        return Number.POSITIVE_INFINITY;
      }
      const amount = Number(service.priceAmount);
      return Number.isFinite(amount) ? amount : Number.POSITIVE_INFINITY;
    };
    return Array.from(grouped)
      .sort(([a], [b]) => {
        const aOrder = typeOrder.get(a) ?? Number.MAX_SAFE_INTEGER;
        const bOrder = typeOrder.get(b) ?? Number.MAX_SAFE_INTEGER;
        if (aOrder !== bOrder) return aOrder - bOrder;
        if (a === '未分類' && b !== '未分類') return 1;
        if (b === '未分類' && a !== '未分類') return -1;
        return a.localeCompare(b, 'zh-Hant');
      })
      .map(([typeName, items]) => ({
        typeName,
        items: items.slice().sort((a, b) => {
          const aPrice = price(a);
          const bPrice = price(b);
          if (aPrice !== bPrice) return aPrice < bPrice ? -1 : 1;
          return String(a?.title || '').localeCompare(String(b?.title || ''), 'zh-Hant') ||
            String(a?.serviceId || '').localeCompare(String(b?.serviceId || ''));
        }),
      }));
  }

  const editableService = (service, deleting = false) => !parkedBooking() || service.preactivation === true || (service.preconfigurable === true && (!deleting || !(state.catalog.pendingServiceEdits || []).some(draft => draft.serviceId === service.serviceId)));

  function renderPendingServiceChanges(section, drafts, labelText) {
    if (!section) return;
    const rows = parkedBooking() ? (drafts || []) : [];
    const list = section.querySelector('.booking-admin-service-list');
    list.replaceChildren();
    section.hidden = rows.length === 0;
    for (const draft of rows) {
      const row = document.createElement('div');
      row.className = 'booking-admin-service-row';
      const detail = document.createElement('span');
      const label = document.createElement('strong');
      label.textContent = draft.title;
      detail.append(label);
      if (draft.conflicted === true) {
        const note = document.createElement('small');
        note.textContent = '正式項目或類型已變更。請先撤回這份修改，再使用目前的資料設定。';
        detail.append(note);
      }
      const discard = actionButton(labelText, 'button button-outline', () =>
        runPageAction(els.bookingAdminServiceMessage, () => manageRequest('admin.booking.service.discard-draft', {
          serviceId: draft.serviceId, expectedUpdatedAt: draft.updatedAt, requestId: crypto.randomUUID(),
        }, true)));
      discard.setAttribute('aria-label', labelText + ' ' + draft.title);
      row.append(detail, discard);
      list.append(row);
    }
  }

  function renderServices() {
    if (!els.bookingAdminServiceList) return;
    renderPendingServiceChanges(els.bookingAdminPendingServiceEdits, state.catalog.pendingServiceEdits, '撤回預存修改');
    renderPendingServiceChanges(els.bookingAdminPendingServiceRemovals, state.catalog.pendingServiceRemovals, '撤回移除');
    const rows = state.catalog.services || [];
    els.bookingAdminServiceList.replaceChildren();
    els.bookingAdminServiceEmpty.classList.toggle('hidden', rows.length > 0);
    const groups = groupServicesByTypeAndPrice(rows, state.catalog.serviceTypes || []);
    groups.forEach(({ typeName, items }, groupIndex) => {
      const serviceGroup = document.createElement('section');
      serviceGroup.className = 'booking-admin-service-group';
      const groupHeading = document.createElement('div');
      groupHeading.className = 'booking-admin-service-group-heading';
      const groupTitle = document.createElement('h4');
      groupTitle.id = `bookingAdminServiceGroupTitle${groupIndex}`;
      groupTitle.textContent = `${typeName}（${items.length} 項）`;
      serviceGroup.setAttribute('aria-labelledby', groupTitle.id);
      const orderNote = document.createElement('small');
      orderNote.textContent = '價格由低至高';
      groupHeading.append(groupTitle, orderNote);
      const serviceGroupList = document.createElement('div');
      serviceGroupList.className = 'booking-admin-service-group-list';
      serviceGroup.append(groupHeading, serviceGroupList);
      items.forEach((service) => {
      const row = document.createElement('div');
      row.className = `booking-admin-service-row${service.isActive ? '' : ' inactive'}`;
      row.style.cursor = 'default';
      const left = document.createElement('span');
      left.style.gridTemplateColumns = 'auto 1fr'; left.style.alignItems = 'start'; left.style.columnGap = '10px';
      const check = document.createElement('input');
      check.disabled = !editableService(service);
      check.type = 'checkbox'; check.checked = state.selected.has(service.serviceId); check.setAttribute('aria-label', `選取 ${service.title}`);
      check.style.width = '18px'; check.style.height = '18px'; check.style.marginTop = '2px';
      check.addEventListener('change', () => { check.checked ? state.selected.add(service.serviceId) : state.selected.delete(service.serviceId); updateBatchButtons(); });
      const text = document.createElement('span');
      const title = document.createElement('strong'); title.textContent = service.title;
      const meta = document.createElement('small'); meta.textContent = `類型 ${service.serviceType || '未設定'} · ${service.durationMinutes} 分鐘 · ${formatMoney(service.priceAmount)} · ${service.femaleRequiresFemaleTechnician ? ' · 女性顧客限女性技師' : ''}${service.requiresCompanionService ? '加購／需搭配一般項目 · ' : ''}${service.isActive ? '開放' : '停用'}`;
      text.append(title, meta);
      if (service.preactivation === true || service.pendingActivation === true) {
        const draftNote = document.createElement('small'); draftNote.textContent = '尚未發布，開通預約後才套用';
        text.append(draftNote);
      }
      if (service.nextPriceAt && state.config?.pricePublishing === true) {
        const upcoming = document.createElement('small');
        upcoming.textContent = '下次調價：' + new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(service.nextPriceAt)) + '（台北時間）';
        text.append(upcoming);
      }
      if(!canEditServiceCatalog()){left.style.gridTemplateColumns='1fr';left.append(text);row.append(left);serviceGroupList.appendChild(row);return;}
      left.append(check, text);
      const actions = document.createElement('span'); actions.className = 'booking-admin-actions'; actions.style.margin = '0';
      if (editableService(service)) actions.append(actionButton('修改', 'button button-outline', () => openServiceModal(service)));
      if (editableService(service, true)) actions.append(actionButton('刪除', 'button button-danger', () => deleteService(service)));
      if (state.config?.pricePublishing === true && (!parkedBooking() || Boolean(service.priceVersion))) actions.prepend(actionButton(parkedBooking() ? '預存調價' : '調整價格', 'button button-outline', () => window.BookingPriceEditor.open({ service, pendingActivation: parkedBooking(), request: (action,payload) => manageRequest(action,window.NativeAdminWorkbench ? {...payload,serviceId:service.serviceId} : payload,action !== 'admin.booking.price.catalog'), onSaved: () => refreshCatalogOrBooking(false) })));
      row.append(left, actions); serviceGroupList.appendChild(row);
      });
      els.bookingAdminServiceList.appendChild(serviceGroup);
    });
    updateBatchButtons();
  }

  function updateBatchButtons() {
    if (!els.bookingAdminBatchEditButton || !els.bookingAdminBatchDeleteButton) return;
    const selected = state.catalog.services.filter(service => state.selected.has(service.serviceId) && editableService(service));
    const count = selected.length;
    els.bookingAdminBatchEditButton.disabled = count === 0;
    els.bookingAdminBatchDeleteButton.disabled = count === 0 || selected.some(service => !editableService(service, true));
    els.bookingAdminBatchEditButton.textContent = count ? `批次修改（${count}）` : '批次修改';
    els.bookingAdminBatchDeleteButton.textContent = count ? `批次刪除（${count}）` : '批次刪除';
  }

  async function saveMessages(event) {
    event.preventDefault();
    if (state.messagesSaving || !state.messagesDirty) return;
    const fields = {
      bookingNotice: String(els.bookingAdminNotice.value || '').replace(/\r\n?/g, '\n'),
      onsiteEditMessage: String(els.bookingAdminOnsiteEditMessage.value || '').replace(/\r\n?/g, '\n'),
      pendingMessage: String(els.bookingAdminPendingMessage.value || '').replace(/\r\n?/g, '\n'),
      reminderMessage: String(els.bookingAdminReminderMessage.value || '').replace(/\r\n?/g, '\n'),
    };
    if (fields.bookingNotice.length > 2000) return showMessage(els.bookingAdminMessagesStatus, '預約說明不可超過 2,000 字。', 'error');
    if (!fields.onsiteEditMessage.trim() || fields.onsiteEditMessage.length > 400) {
      return showMessage(els.bookingAdminMessagesStatus, '現場修改提醒必須為 1–400 字。', 'error');
    }
    for (const [key, label] of [['pendingMessage', '預約申請'], ['reminderMessage', '預約提醒']]) {
      const value = fields[key];
      if (!value.trim() || value.length > 400) return showMessage(els.bookingAdminMessagesStatus, label + '訊息必須為 1–400 字。', 'error');
    }
    state.messagesSaving = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    const previousDisabled = new Map([...els.bookingAdminMessagesForm.querySelectorAll('textarea,button')].map(control => [control, control.disabled]));
    for (const control of previousDisabled.keys()) control.disabled = true;
    els.bookingAdminMessagesForm.setAttribute('aria-busy', 'true');
    els.bookingAdminMessagesSave.textContent = '儲存中…';
    clearMessage(els.bookingAdminMessagesStatus);
    updateMessagesDraft();
    try {
      const result = await manageRequest('admin.booking.messages.save', {
        ...fields,
        expectedUpdatedAt: state.messagesDraftVersion,
      }, true);
      if (!result.updatedAt || !result.messages) throw clientError('API_RESPONSE_UNCERTAIN', '無法確認所有訊息是否成功儲存，請重新載入核對。');
      state.booking.settings = { ...state.booking.settings, ...result.messages, updatedAt: result.updatedAt };
      state.messagesDirty = false;
      renderMessages(true);
      if (!state.settingsDirty) renderSettings(true);
      showMessage(els.bookingAdminMessagesStatus, parkedBooking()
        ? '四項訊息已預先儲存，開通預約後套用。'
        : '四項訊息已一次儲存；拒絕預約說明以「櫃檯設定」的拒絕原因為準。', 'success');
    } catch (error) {
      const conflict = /CONFLICT|STALE_VERSION|VERSION_MISMATCH/i.test(String(error?.code || ''));
      showMessage(els.bookingAdminMessagesStatus, conflict
        ? '其他管理員已修改設定；本頁草稿已保留。請核對最新訊息後重新儲存。'
        : error?.message || '儲存失敗，所有草稿已保留。', 'error');
    } finally {
      state.messagesSaving = false;
      finishPending?.();
      for (const [control, disabled] of previousDisabled) control.disabled = disabled;
      els.bookingAdminMessagesForm.removeAttribute('aria-busy');
      els.bookingAdminMessagesSave.textContent = '儲存所有訊息';
      updateMessagesDraft();
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (state.busy || !canConfigureBooking() || !canUseBookingSetting('shared')) return;
    const minAdvanceDays = Number(els.bookingAdminAdvanceDays.value);
    const maxAdvanceDays = Number(els.bookingAdminMaxAdvanceDays.value);
    const monthInput = els.bookingAdminMaxAdvanceMonths;
    const maxAdvanceMonths = monthInput.value === '' ? null : monthInput.valueAsNumber;
    const monthsChanged = maxAdvanceMonths !== (state.booking.settings?.maxAdvanceMonths ?? null);
    const pendingBookingLimit = els.bookingAdminPendingBookingLimit.valueAsNumber;
    const storeServiceNameInput = String(els.bookingAdminStoreServiceName.value || '');
    const trimmedStoreServiceName = storeServiceNameInput.trim();
    const storeServiceName = ['', '到店準備', '店內服務（肩頸／龜苓膏／熱茶）'].includes(trimmedStoreServiceName)
      ? '店內服務' : trimmedStoreServiceName;
    const storeServiceNameChanged = storeServiceName !== String(state.booking.settings?.storeServiceName || '店內服務');
    const storeServiceMinutes = Number(els.bookingAdminStoreServiceMinutes.value);
    const slotIntervalMinutes = Number(els.bookingAdminSlotInterval.value);
    const workStartTime = els.bookingAdminStartTime.value;
    const workEndTime = els.bookingAdminEndTime.value;
    const phoneBookingNumber = String(els.bookingAdminPhoneNumber.value || '').trim();
    if (!Number.isInteger(minAdvanceDays) || minAdvanceDays < 0 || minAdvanceDays > 365) return showMessage(els.bookingAdminSettingsMessage, '提前預約天數必須介於 0–365 天。', 'error');
    if (!Number.isInteger(maxAdvanceDays) || maxAdvanceDays < 0 || maxAdvanceDays > 365) return showMessage(els.bookingAdminSettingsMessage, '最遠可預約天數必須介於 0–365 天；0 代表不限制。', 'error');
    if (monthInput.validity?.badInput || maxAdvanceMonths !== null && (!Number.isInteger(maxAdvanceMonths) || maxAdvanceMonths < 0 || maxAdvanceMonths > 12)) return showMessage(els.bookingAdminSettingsMessage, '最多可預約月份須介於 0–12；留空代表不限。', 'error');
    if (!Number.isInteger(pendingBookingLimit) || pendingBookingLimit < 0 || pendingBookingLimit > 100) return showMessage(els.bookingAdminSettingsMessage, '每位用戶待確認預約上限必須介於 0–100 筆；0 代表不限制。', 'error');
    if (maxAdvanceDays > 0 && maxAdvanceDays < minAdvanceDays) return showMessage(els.bookingAdminSettingsMessage, '最遠可預約天數不可小於需要提前的天數。', 'error');
    if (phoneBookingNumber && (phoneBookingNumber.length > 25 || !/^[+]?[0-9][0-9 ()-]{4,24}$/.test(phoneBookingNumber) || (phoneBookingNumber.match(/[0-9]/g) || []).length < 6 || (phoneBookingNumber.match(/[0-9]/g) || []).length > 15)) return showMessage(els.bookingAdminSettingsMessage, '店家電話格式錯誤，請使用 6–15 位數字，可搭配 +、空格、括號或連字號。', 'error');
    if (Array.from(storeServiceName).length > 60 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(storeServiceNameInput)) {
      showMessage(els.bookingAdminSettingsMessage, '店內服務名稱須為不超過 60 字的單行文字。', 'error');
      els.bookingAdminStoreServiceName.focus();
      return;
    }
    if (!Number.isInteger(storeServiceMinutes) || storeServiceMinutes < 1 || storeServiceMinutes > 720) return showMessage(els.bookingAdminSettingsMessage, '店內服務分鐘必須介於 1–720 分鐘。', 'error');
    if (state.booking.settings?.technicianHoursEnabled !== true && (!/^\d{2}:\d{2}$/.test(workStartTime) || !/^\d{2}:\d{2}$/.test(workEndTime) || workStartTime === workEndTime || [workStartTime, workEndTime].some((time) => Number(time.slice(0, 2)) > 23 || Number(time.slice(3)) > 59 || Number(time.slice(3)) % 5 !== 0))) return showMessage(els.bookingAdminSettingsMessage, '工作時間格式錯誤或時段長度為零。', 'error');
    if (!Number.isInteger(slotIntervalMinutes) || slotIntervalMinutes < 5 || slotIntervalMinutes > 120 || slotIntervalMinutes % 5 !== 0) return showMessage(els.bookingAdminSettingsMessage, '切分間隔須為 5–120 分鐘的 5 分鐘倍數。', 'error');
    const allowMemberBookingEdit=els.bookingAdminAllowMemberBookingEdit.checked;
    const bookingReceiptReviewEnabled=els.bookingAdminReceiptReviewEnabled.checked;
    const editChanged=allowMemberBookingEdit!==(state.booking.settings?.allowMemberBookingEdit!==false);
    const receiptChanged=bookingReceiptReviewEnabled!==(state.booking.settings?.bookingReceiptReviewEnabled!==false);
    const appendFrontdeskCopyLink=els.bookingAdminAppendFrontdeskCopyLink.checked;
    const copySettingChanged=state.booking.settings?.frontdeskCopySettingAvailable===true&&
      appendFrontdeskCopyLink!==(state.booking.settings?.appendFrontdeskCopyLink!==false);
    const snapshotAllowed = canConfigureSnapshot();
    // Unrelated settings saves must round-trip the stored snapshot policy, not
    // a hidden editor, while these feature grants are disabled.
    const snapshotLocationRequired = snapshotAllowed ? els.bookingAdminSnapshotLocationRequired.checked
      : state.booking.settings?.snapshotLocationRequired === true;
    const snapshotLocations = snapshotAllowed ? (window.TicketLocationEditors?.snapshot?.get() || [])
      : (state.booking.settings?.snapshotLocations || []);
    if (snapshotLocationRequired && !snapshotLocations.length) return showMessage(els.bookingAdminSettingsMessage, '請先新增至少一個快照允許地點，才能啟用定位限制。', 'error');
    state.busy = true; const finishPending = window.AdminBookingUX?.begin?.(); clearMessage(els.bookingAdminSettingsMessage);
    const previousDisabled = new Map([...els.bookingAdminSettingsForm.querySelectorAll('input,select,textarea,button')].map((control) => [control, control.disabled]));
    for (const control of previousDisabled.keys()) control.disabled = true;
    els.bookingAdminSettingsForm.setAttribute('aria-busy', 'true');
    els.bookingAdminSaveSettingsButton.disabled = true;
    els.bookingAdminSaveSettingsButton.textContent = '儲存中…';
    els.bookingAdminDiscardSettingsButton.disabled = true;
    els.bookingAdminDraftStatus.textContent = '正在儲存，請勿重複送出。';
    try {
      const result = await manageRequest('admin.booking.settings.save', {
        ...(state.booking.settings?.technicianHoursEnabled === true ? {} : {
          workStartTime: els.bookingAdminStartTime.value,
          workEndTime: els.bookingAdminEndTime.value,
        }),
        slotIntervalMinutes,
        minAdvanceDays,
        maxAdvanceDays,
        ...(monthsChanged ? { maxAdvanceMonths } : {}),
        ...(editChanged ? { allowMemberBookingEdit } : {}),
        ...(receiptChanged ? { bookingReceiptReviewEnabled } : {}),
        ...(copySettingChanged ? { appendFrontdeskCopyLink } : {}),
        pendingBookingLimit,
        phoneBookingNumber,
        storeServiceMinutes,
        ...(storeServiceNameChanged ? { storeServiceName } : {}),
        snapshotLocationRequired,
        snapshotLocations,
        expectedUpdatedAt: state.settingsDraftVersion,
      }, true);
      if (!result.settings || !result.settings.updatedAt || (monthsChanged && result.settings.maxAdvanceMonths !== maxAdvanceMonths) || (storeServiceNameChanged && result.settings.storeServiceName !== storeServiceName) ||
          (editChanged && result.settings.allowMemberBookingEdit !== allowMemberBookingEdit) ||
          (receiptChanged && result.settings.bookingReceiptReviewEnabled !== bookingReceiptReviewEnabled) ||
          (copySettingChanged && result.settings.appendFrontdeskCopyLink !== appendFrontdeskCopyLink))
        throw clientError('API_RESPONSE_UNCERTAIN', '儲存回應缺少可確認的版本或名稱；請重新載入核對後再操作。');
      // Party size and technician policies come from the resource bootstrap,
      // which is not repeated when switching directly to registration.
      state.booking.settings = { ...state.booking.settings, ...result.settings };
      if(copySettingChanged)window.BookingCopyText?.invalidateFrontdesk?.();
      renderSettings(true);
      showMessage(els.bookingAdminSettingsMessage, '預約與票券共用設定已儲存。', 'success');
    } catch (error) {
      const conflict = /CONFLICT|STALE_VERSION|VERSION_MISMATCH/i.test(String(error?.code || ''));
      const uncertain = error?.code === 'API_RESPONSE_UNCERTAIN';
      showMessage(els.bookingAdminSettingsMessage, conflict
        ? '設定版本已變更，未儲存草稿仍保留。請先記下變更，再重新載入比較，勿直接覆寫。'
        : uncertain ? '無法確認這次是否已儲存；目前輸入仍保留。請重新載入核對結果，避免重複送出。'
          : error?.message || '儲存失敗；目前輸入仍保留。', 'error');
    } finally {
      state.busy = false;
      finishPending?.();
      for (const [control, disabled] of previousDisabled) control.disabled = disabled;
      els.bookingAdminAppendFrontdeskCopyLink.disabled=state.booking.settings?.frontdeskCopySettingAvailable!==true;
      els.bookingAdminSettingsForm.removeAttribute('aria-busy');
      els.bookingAdminSaveSettingsButton.disabled = false;
      els.bookingAdminSaveSettingsButton.textContent = '儲存預約與票券設定';
      updateSettingsDraft();
    }
  }

  // A revoked points grant intentionally withholds pointCards from the booking
  // bootstrap. When access returns, re-fetch the authoritative catalog before
  // rebuilding the still-open type editor's options; keep its unsaved fields.
  window.addEventListener('member-admin:features-updated', () => {
    if (els.bookingAdminCrudModalBody && !canBookForMember()) clearProxyAccess();
    const benefitsForm=els.bookingAdminCrudModalBody?.querySelector('[data-native-booking-benefits]');
    if(benefitsForm && benefitsForm.dataset.nativeBookingBenefits!==nativeBookingBenefitsRights())closeModal(true);
    if(els.bookingAdminQueue && (window.NativeAdminWorkbench ? rootBookingQueueVisible() : state.booking.bookings.length))renderBookings();
    const riskAllowed=canUseBookingSetting('risk');
    if (riskSettingAllowed&&!riskAllowed) {
      riskAccessRevision++;
      riskNeedsReload=true;
      riskReload=null;
      els.bookingAdminRiskMount?.replaceChildren();
    }
    riskSettingAllowed=riskAllowed;
    if(els.bookingAdminSettingsForm&&!canUseBookingSetting('shared')&&state.settingsDirty){
      renderSettings(true);clearMessage(els.bookingAdminSettingsMessage);
    }
    if(els.bookingAdminMessagesForm&&!canUseBookingSetting('messages')&&state.messagesDirty){
      renderMessages(true);clearMessage(els.bookingAdminMessagesStatus);
    }
    syncServiceCatalogAccess();
    syncSnapshotModeAvailability();
    if (window.BusinessWorkspace?.allows('booking') === false) {
      clearCatalogPriceRefresh();
      if (window.NativeAdminWorkbench && els.bookingTab) clearRootBookingQueue();
    }
    if (els.bookingTab?.getAttribute('aria-selected')==='true') setSubtab(state.subtab);
    if (technicianPanelVisible() && canConfigureBooking()) void refreshTechnicianCatalog();
    const pointsAllowed = window.BusinessWorkspace?.allows('points') !== false;
    const wasAllowed = state.previousPointsGrant;
    state.previousPointsGrant = pointsAllowed;
    if (pointsAllowed && wasAllowed === false && window.BusinessWorkspace?.allows('booking') !== false) {
      void refreshCatalogOrBooking(false);
    } else {
      syncTypeRewardCards();
    }
  });
  function syncTypeRewardCards() {
    const select=els.bookingAdminCrudModalBody?.querySelector('[data-type-reward-card]');
    if(!select||window.BusinessWorkspace?.allows('points')===false)return;
    const value=select.value,previous=select.selectedOptions[0]?.textContent;
    const cards=state.catalog.pointCards||[];
    select.innerHTML='<option value="">請選擇集點卡</option>'+cards.map(card=>`<option value="${escapeAttr(card.id)}">${escapeHtml(card.title||card.cardId||'集點卡')}</option>`).join('');
    if(value&&!cards.some(card=>String(card.id)===value)){
      const retained=new Option(previous||'原選擇目前不可用',value);retained.disabled=true;select.append(retained);
    }
    select.value=value;
  }

  function openTypeModal(type) {
    if(!canEditServiceCatalog())return;
    els.bookingAdminCrudModalTitle.textContent = type ? '修改項目類型' : '新增項目類型';
    const cards = state.catalog.pointCards || [];
    const cardOptions = ['<option value="">請選擇集點卡</option>', ...cards.map((card) => `<option value="${escapeAttr(card.id)}">${escapeHtml(card.title || card.cardId || '集點卡')}</option>`)].join('');
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form">
      <label>項目類型名稱<input data-type-name maxlength="80" required></label>
      <label class="booking-admin-toggle"><input data-type-reward-enabled type="checkbox"><span><strong>完成服務自動集點</strong><small>管理員確認服務完成後，依此類型實際服務分鐘自動加點；店內服務時間不計入。</small></span></label>
      <div data-type-reward-fields style="display:grid;gap:12px">
        <label>每多少服務分鐘獲得 1 點<input data-type-reward-minutes type="number" min="1" max="10080" step="1" placeholder="例如：60"></label>
        <label>加到哪張集點卡<select data-type-reward-card>${cardOptions}</select></label>
        <small>同一筆完成服務會以此類型的服務分鐘計算：可獲得點數 = 服務分鐘 ÷ 設定分鐘數（無條件捨去）。</small>
      </div>
      <div data-modal-message class="form-message hidden"></div>
      <div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">${type ? '儲存修改' : '新增類型'}</button></div>
    </form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    const input = form.querySelector('[data-type-name]');
    const enabled = form.querySelector('[data-type-reward-enabled]');
    const rewardFields = form.querySelector('[data-type-reward-fields]');
    const minutesInput = form.querySelector('[data-type-reward-minutes]');
    const cardSelect = form.querySelector('[data-type-reward-card]');
    input.value = type?.name || '';
    minutesInput.value = type?.rewardMinutesPerPoint ? String(type.rewardMinutesPerPoint) : '';
    cardSelect.value = type?.rewardPointCardId || '';
    enabled.checked = Boolean(type?.rewardMinutesPerPoint && type?.rewardPointCardId);

    syncTypeRewardCards();
    const syncRewardFields = () => {
      rewardFields.classList.toggle('hidden', !enabled.checked);
      minutesInput.disabled = !enabled.checked;
      cardSelect.disabled = !enabled.checked;
    };
    enabled.addEventListener('change', () => {
      if (enabled.checked && !(state.catalog.pointCards || []).length) {
        enabled.checked = false;
        syncRewardFields();
        return showMessage(form.querySelector('[data-modal-message]'), '目前沒有可使用的集點卡，請先建立並啟用集點卡。', 'error');
      }
      clearMessage(form.querySelector('[data-modal-message]'));
      syncRewardFields();
    });
    syncRewardFields();

    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      let rewardMinutesPerPoint = null;
      let rewardPointCardId = null;
      const pointsAllowed=window.BusinessWorkspace?.allows('points')!==false;
      if (pointsAllowed && enabled.checked) {
        rewardMinutesPerPoint = Number(minutesInput.value);
        rewardPointCardId = cardSelect.value;
        if (!Number.isInteger(rewardMinutesPerPoint) || rewardMinutesPerPoint < 1 || rewardMinutesPerPoint > 10080) {
          return showMessage(form.querySelector('[data-modal-message]'), '自動集點分鐘必須介於 1–10,080 分鐘。', 'error');
        }
        if (!rewardPointCardId) {
          return showMessage(form.querySelector('[data-modal-message]'), '請選擇要自動加點的集點卡。', 'error');
        }
      }
      // Omit the optional rule on unrelated edits while points is disabled;
      // the server preserves the existing rule instead of silently clearing it.
      const payload = { name, ...(pointsAllowed?{rewardMinutesPerPoint,rewardPointCardId}:{}) };
      if (type) {
        payload.typeId = type.id;
        if (window.NativeAdminWorkbench) payload.expectedUpdatedAt=type.updatedAt;
      }
      await runModalAction(async () => manageRequest(type ? 'admin.booking.type.update' : 'admin.booking.type.create', payload, true));
    });
    if (showModal('type',true)) input.focus();
  }

  async function deleteType(type) {
    if(!canEditServiceCatalog())return;
    if (!window.confirm(`確定刪除項目類型「${type.name}」？\n若仍有預約項目使用，系統會拒絕刪除。`)) return;
    await runPageAction(els.bookingAdminTypeMessage, async () => manageRequest('admin.booking.type.delete', { typeId: type.id, ...(window.NativeAdminWorkbench ? {expectedUpdatedAt:type.updatedAt} : {}) }, true));
  }

  function serviceFormHtml(service = {}) {
    const options = ['<option value="">請選擇項目類型</option>', ...(state.catalog.serviceTypes || []).map((type) => `<option value="${escapeAttr(type.name)}">${escapeHtml(type.name)}</option>`)].join('');
    const priceLocked = service.serviceId && service.preactivation !== true && (state.config?.pricePublishing === true || parkedBooking());
    return `<label>預約項目名稱<input data-field="title" maxlength="100" required value="${escapeAttr(service.title || '')}"></label><label>項目類型<select data-field="serviceType" required>${options}</select></label><label>服務時間（分鐘）<input data-field="durationMinutes" type="number" min="1" max="720" step="1" required value="${Number(service.durationMinutes || 30)}"></label><label>價格（NT$）<input data-field="priceAmount" ${priceLocked ? 'readonly aria-describedby="priceEditHint"' : ''} type="number" min="0" max="10000000" step="1" required value="${Number(service.priceAmount || 0)}"></label>${priceLocked ? `<small id="priceEditHint">${parkedBooking()?'預存項目設定不會調整既有價格。':'價格請使用「調整價格」立即發佈或設定時間。'}</small>` : ''}<label class="booking-admin-toggle"><input data-field="requiresCompanionService" type="checkbox" ${service.requiresCompanionService ? 'checked' : ''}><span><strong>加購項目，需搭配其他項目</strong><small>開啟後不能單獨預約；同一位預約人至少還要選擇一個一般項目。</small></span></label><label class="booking-admin-toggle"><input data-field="femaleRequiresFemaleTechnician" type="checkbox" ${service.femaleRequiresFemaleTechnician === true ? 'checked' : ''}><span><strong>女性顧客限定女性技師服務</strong><small>只套用此預約項目，不影響同類型的其他項目。</small></span></label><label class="booking-admin-toggle"><input data-field="isActive" type="checkbox" ${service.isActive === false ? '' : 'checked'}><span><strong>開放會員預約</strong><small>${parkedBooking()?'預存不會開放會員預約，需另外開通預約功能。':'關閉後會員端不再顯示，既有預約紀錄仍保留。'}</small></span></label>`;
  }

  function openServiceModal(service) {
    if(!canEditServiceCatalog())return;
    if (service && !editableService(service)) return;
    if (!state.catalog.serviceTypes.length) return window.alert('請先新增至少一個項目類型。');
    els.bookingAdminCrudModalTitle.textContent = service ? '修改預約項目' : '新增預約項目';
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form">${serviceFormHtml(service || {})}<div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">儲存預約項目</button></div></form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    form.querySelector('[data-field="serviceType"]').value = service?.serviceType || '';
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); const payload = readServiceForm(form);
      if (service) { payload.serviceId = service.serviceId; payload.expectedUpdatedAt = service.updatedAt || ''; if (state.config?.pricePublishing === true && !parkedBooking()) payload.expectedPrices = [{serviceId:service.serviceId,priceAmount:service.priceAmount,priceVersion:service.priceVersion}]; }
      await runModalAction(async () => manageRequest('admin.booking.service.save', payload, true));
    });
    showModal(service ? (parkedBooking() ? 'service-draft' : '') : 'service-create',true);
  }

  function readServiceForm(form) {
    return {
      title: form.querySelector('[data-field="title"]').value.trim(),
      serviceType: form.querySelector('[data-field="serviceType"]').value,
      durationMinutes: Number(form.querySelector('[data-field="durationMinutes"]').value),
      priceAmount: Number(form.querySelector('[data-field="priceAmount"]').value),
      requiresCompanionService: form.querySelector('[data-field="requiresCompanionService"]').checked,
      femaleRequiresFemaleTechnician: form.querySelector('[data-field="femaleRequiresFemaleTechnician"]').checked,
      isActive: form.querySelector('[data-field="isActive"]').checked,
    };
  }

  async function deleteService(service) {
    if(!canEditServiceCatalog())return;
    if (!editableService(service, true)) return;
    if (parkedBooking() && service.preactivation !== true && !window.confirm('確定預存移除「' + service.title + '」？開通預約前不會變更正式項目。')) return;
    if ((!parkedBooking() || service.preactivation === true) && !window.confirm(`確定刪除預約項目「${service.title}」？\n既有預約紀錄會保留。`)) return;
    await runPageAction(els.bookingAdminServiceMessage, async () => manageRequest('admin.booking.service.delete', { serviceId: service.serviceId, expectedUpdatedAt: service.updatedAt || '' }, true));
  }

  function openBatchModal(mode) {
    if(!canEditServiceCatalog())return;
    if (!state.catalog.serviceTypes.length) return window.alert('請先新增至少一個項目類型。');
    const source = mode === 'update' ? state.catalog.services.filter((service) => state.selected.has(service.serviceId) && editableService(service)) : [{}, {}];
    if (mode === 'update' && !source.length) return;
    els.bookingAdminCrudModalTitle.textContent = mode === 'create' ? '批次新增預約項目' : `批次修改預約項目（${source.length}）`;
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form"><div data-batch-rows></div>${mode === 'create' ? '<button data-add-row class="button button-outline" type="button">＋ 新增一列</button>' : ''}<div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">套用批次操作</button></div></form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    const rows = form.querySelector('[data-batch-rows]');
    source.forEach((service) => appendBatchRow(rows, service, mode));
    form.querySelector('[data-add-row]')?.addEventListener('click', () => appendBatchRow(rows, {}, mode));
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const operations = [...rows.querySelectorAll('[data-batch-row]')].map((row) => {
        const payload = readServiceForm(row);
        if (mode === 'update') { payload.serviceId = row.dataset.serviceId; payload.expectedUpdatedAt = row.dataset.updatedAt || ''; }
        return { op: mode, ...payload };
      });
      if (!operations.length) return;
      await runModalAction(async () => manageRequest('admin.booking.services.batch', { operations, ...(mode === 'update' && !parkedBooking() && state.config?.pricePublishing === true ? {expectedPrices:source.map(service=>({serviceId:service.serviceId,priceAmount:service.priceAmount,priceVersion:service.priceVersion}))} : {}) }, true));
    });
    showModal(mode === 'create' ? 'service-create' : (parkedBooking() ? 'service-draft' : ''),true);
  }

  function appendBatchRow(container, service, mode) {
    const row = document.createElement('div');
    row.dataset.batchRow = '1'; row.dataset.serviceId = service.serviceId || ''; row.dataset.updatedAt = service.updatedAt || '';
    row.style.cssText = 'padding:12px 0;border-bottom:1px solid rgba(23,53,46,.1);display:grid;gap:10px';
    row.innerHTML = serviceFormHtml(service);
    row.querySelector('[data-field="serviceType"]').value = service.serviceType || '';
    if (mode === 'create') row.appendChild(actionButton('移除此列', 'button button-outline', () => row.remove()));
    container.appendChild(row);
  }

  async function batchDelete() {
    if(!canEditServiceCatalog())return;
    const selected = state.catalog.services.filter((service) => state.selected.has(service.serviceId) && editableService(service));
    if (!selected.length || selected.some(service => !editableService(service, true)) || !window.confirm(`確定批次刪除 ${selected.length} 個預約項目？\n既有預約紀錄會保留。`)) return;
    const operations = selected.map((service) => ({ op: 'delete', serviceId: service.serviceId, expectedUpdatedAt: service.updatedAt || '' }));
    await runPageAction(els.bookingAdminServiceMessage, async () => manageRequest('admin.booking.services.batch', { operations }, true));
  }

  async function runModalAction(fn, refresh = true) {
    if (state.busy) return;
    state.busy = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    const message = els.bookingAdminCrudModalBody.querySelector('[data-modal-message]');
    try {
      if (await fn() === false) return;
      state.selected.clear();
      // Keep the modal open until the authoritative catalog is refreshed.
      // Otherwise a user can immediately trigger another batch action while
      // state.busy is still true, causing the next action to be silently ignored.
      if (refresh) await refreshCatalogOrBooking(true);
      closeModal(true);
    }
    catch (error) { if (['BOOKING_CONFLICT','BOOKING_NO_SHOW_NOT_ALLOWED'].includes(error?.code)) await refreshCatalogOrBooking(false); showMessage(message, error?.message || '操作失敗。', 'error'); }
    finally { state.busy = false; finishPending?.(); }
  }

  async function runPageAction(messageElement, fn) {
    if (state.busy) return;
    state.busy = true; clearMessage(messageElement);
    const finishPending = window.AdminBookingUX?.begin?.();
    try { await fn(); state.selected.clear(); await refreshCatalogOrBooking(true); }
    catch (error) { showMessage(messageElement, error?.message || '操作失敗。', 'error'); }
    finally { state.busy = false; finishPending?.(); }
  }

  function bookingVisibleItems(booking) { return Array.isArray(booking?.items) ? booking.items.filter((item) => item.serviceId !== STORE_SERVICE_ID) : []; }
  function bookingStoreItem(booking) { return Array.isArray(booking?.items) ? booking.items.find((item) => item.serviceId === STORE_SERVICE_ID) : null; }
  function bookingDisplayTitle(booking) {
    const titles = bookingVisibleItems(booking).map((item) => item.serviceTitle).filter(Boolean);
    return titles.length ? titles.join(' + ') : booking.serviceTitle || '預約項目';
  }

  function compareBookingSchedule(a, b) {
    const date = (booking) => String(booking?.bookingDate || '9999-12-31');
    const time = (booking) => String(booking?.startTime || '99:99').slice(0, 5);
    return date(a).localeCompare(date(b)) || time(a).localeCompare(time(b)) ||
      String(a?.bookingId || '').localeCompare(String(b?.bookingId || ''));
  }

  function openBookingItemsModal(booking) {
    const services = (state.catalog.services || []).filter((service) => service.serviceId !== STORE_SERVICE_ID);
    if (!services.length) return window.alert('目前沒有可供管理員選擇的服務項目。');
    const current = new Map(bookingVisibleItems(booking).map((item) => [item.serviceId, Number(item.quantity || 1)]));
    els.bookingAdminCrudModalTitle.textContent = `現場改單｜${booking.memberDisplayName || '會員'}`;
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form booking-participant-items-form"><p class="booking-admin-time">只修改這筆預約的實際服務項目與數量；原預約日期與時段會保留，不會重新排程。</p><div data-booking-item-rows style="display:grid;gap:10px"></div><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">儲存現場改單</button></div></form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    const rows = form.querySelector('[data-booking-item-rows]');
    const editableRows = [];
    services.forEach((service) => {
      const row = document.createElement('div');
      row.className = 'booking-admin-toggle';
      row.style.alignItems = 'center';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.bookingService = service.serviceId;
      checkbox.checked = current.has(service.serviceId);
      const text = document.createElement('span');
      const title = document.createElement('strong'); title.textContent = `${service.title}${service.isActive ? '' : '（目前停用）'}`;
      const meta = document.createElement('small'); meta.textContent = `${Number(service.durationMinutes || 0)} 分鐘／份 · ${formatMoney(service.priceAmount)}${service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
      text.append(title, meta);
      const quantity = document.createElement('select');
      quantity.dataset.bookingQuantity = service.serviceId;
      quantity.setAttribute('aria-label', `${service.title} 數量`);
      quantity.innerHTML = '<option value="1">1 份</option><option value="2">2 份</option>';
      quantity.value = String(current.get(service.serviceId) || 1);
      quantity.disabled = !checkbox.checked;
      checkbox.addEventListener('change', () => { quantity.disabled = !checkbox.checked; });
      row.append(checkbox, text, quantity);
      editableRows.push({category:service.serviceType,title:title.textContent,service,row,check:checkbox});
    });
    window.BookingServiceCategoryPicker.mountEditableRows(rows,editableRows,0, (state.catalog.serviceTypes || []).map(type => type.name));
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const items = [...form.querySelectorAll('[data-booking-service]:checked')].sort((a,b)=>Number(a.dataset.editableOrder)-Number(b.dataset.editableOrder)).map((checkbox) => ({
        serviceId: checkbox.dataset.bookingService,
        quantity: Number(form.querySelector(`[data-booking-quantity="${checkbox.dataset.bookingService}"]`)?.value || 1),
      }));
      if (!items.length) return showMessage(form.querySelector('[data-modal-message]'), '請至少選擇一個實際服務項目。', 'error');
      const selectedServices = items.map((item) => services.find((service) => service.serviceId === item.serviceId)).filter(Boolean);
      if (selectedServices.some((service) => service.requiresCompanionService) && !selectedServices.some((service) => !service.requiresCompanionService)) {
        return showMessage(form.querySelector('[data-modal-message]'), '加購項目不能單獨使用，請至少再選擇一個一般項目。', 'error');
      }
      await runModalAction(async () => operationsRequest('admin.booking.items.update', {
        bookingId: booking.bookingId,
        expectedUpdatedAt: booking.updatedAt,
        ...window.BookingPricePublishing?.payload(state.config,{items},services) || {items},
      }, true));
    });
    showModal();
  }

  let nativeBenefitsCurrent=null,nativeCorrectionCurrent=null;

  async function openBookingBenefitsModal(booking, native = null) {
    if (!canEditBooking(booking)) return window.alert('這筆預約目前無法修改預約票券。');
    els.bookingAdminCrudModalTitle.textContent = `修改預約票券｜${booking.memberDisplayName || '會員'}`;
    els.bookingAdminCrudModalBody.innerHTML = '<div class="booking-admin-form"><p class="booking-admin-time">正在同步會員可用票券…</p></div>';
    const loading=els.bookingAdminCrudModalBody.firstElementChild;
    if(native){loading.dataset.nativeBookingBenefits=native.rights;nativeBenefitsCurrent=native.current;}
    if(showModal()===false && native){closeModal(true);return;}
    const isOpen=(node)=>node.isConnected&&!els.bookingAdminCrudModal.classList.contains('hidden');
    let result;
    try {
      result = await (native
        ? window.NativeAdminWorkbench.request('admin.booking.benefits.list',{bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt})
        : operationsRequest('admin.booking.benefits.list', { bookingId: booking.bookingId }));
      if(native && (!native.current() || !isOpen(loading))){
        if(isOpen(loading))closeModal(true);
        return;
      }
      if(native && (result?.booking?.bookingId!==booking.bookingId || result.booking.updatedAt!==booking.updatedAt ||
          !Array.isArray(result.booking.benefits) || !Array.isArray(result.catalog?.items)))
        throw clientError('API_RESPONSE_ERROR','無法確認最新預約票券資料，請重新讀取。');
      if(native && result.booking.benefits.some(item=>item?.status==='pending'&&!native.allowsKind(item.kind)))
        throw clientError('BOOKING_BENEFITS_UNAVAILABLE','此預約含目前不可調整的票券，無法變更。');
    } catch (error) {
      if(native){
        if(!isOpen(loading))return;
        const valid=native.current();
        closeModal(true);
        if(valid&&!rootQueueDenied(error))
          showMessage(els.bookingAdminQueueMessage,error?.message||'目前無法讀取會員可用票券。','error');
        return;
      }
      els.bookingAdminCrudModalBody.innerHTML = '<div class="booking-admin-form"><div data-modal-message class="form-message"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">關閉</button></div></div>';
      showMessage(els.bookingAdminCrudModalBody.querySelector('[data-modal-message]'), error?.message || '目前無法讀取會員可用票券。', 'error');
      els.bookingAdminCrudModalBody.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      return;
    }

    const freshBooking = result?.booking && typeof result.booking === 'object' ? result.booking : booking;
    const catalog = result?.catalog && typeof result.catalog === 'object' ? result.catalog : {};
    const available = (Array.isArray(catalog.items) ? catalog.items : [])
      .filter((item) => (item?.kind === 'points' || item?.kind === 'event') && (!native || native.allowsKind(item.kind)));
    const current = (Array.isArray(freshBooking.benefits) ? freshBooking.benefits : [])
      .filter((item) => item?.status === 'pending' && (item?.kind === 'points' || item?.kind === 'event'));
    const currentKeys = new Set(current.map((item) => `${item.kind}:${item.id}`));
    const rowsByKey = new Map();

    available.forEach((item) => {
      const selectionId = String(item?.selectionId || '');
      const key = selectionId ? `${item.kind}:${selectionId}` : `${item.kind}:offer:${String(item?.id || '')}`;
      rowsByKey.set(key, { ...item, selectionId });
    });
    current.forEach((item) => {
      const key = `${item.kind}:${item.id}`;
      if (!rowsByKey.has(key)) {
        rowsByKey.set(key, {
          kind: item.kind,
          selectionId: item.id,
          title: item.title || '預約票券',
          subtitle: '目前已選用，但已不在可用票券清單',
          conditionLabel: '此票券目前已失效或資格已變更；請取消選取後儲存。',
          selectable: false,
          disabledReason: '目前不可繼續綁定此票券',
          invalidCurrent: true,
        });
      }
    });

    const bookingServiceTypes = new Set(
      (Array.isArray(freshBooking.items) ? freshBooking.items : [])
        .map((item) => String(item?.serviceType || '').trim().toLocaleLowerCase('zh-Hant-TW'))
        .filter(Boolean)
    );
    const serviceRequirementMet = (item) => {
      const required = (Array.isArray(item?.requiredServiceTypes) ? item.requiredServiceTypes : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean);
      return !required.length || required.some((value) => bookingServiceTypes.has(value.toLocaleLowerCase('zh-Hant-TW')));
    };
    // A zero remaining allowance is exhausted. Only a zero maximum means unlimited.
    const dailyAllowance = (max, remaining) => Number.isInteger(remaining)
      ? Math.max(0, Math.min(remaining, Number(max) || remaining)) : Number(max) || null;
    const eventLimit = dailyAllowance(catalog.eventTicketMaxPerDay, catalog.eventTicketRemaining);
    const pointLimit = dailyAllowance(catalog.pointTicketMaxPerRedemption, catalog.pointTicketRemaining);

    els.bookingAdminCrudModalBody.innerHTML = '<form class="booking-admin-form"><p class="booking-admin-time">可新增、移除或更換這筆預約要使用的票券。管理端只能選擇會員已持有且目前可用的票券；尚未領取的活動票券不會由管理端代領。</p><div data-booking-benefit-summary class="booking-admin-time"></div><div data-booking-benefit-rows style="display:grid;gap:10px"></div><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">儲存預約票券</button></div></form>';
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    if(native)form.dataset.nativeBookingBenefits=native.rights;
    const rows = form.querySelector('[data-booking-benefit-rows]');
    const summary = form.querySelector('[data-booking-benefit-summary]');
    const kindLabel = { points: '集點卡票券', event: '活動票券' };

    const ordered = [...rowsByKey.values()].sort((left, right) => {
      const kindDiff = String(left.kind).localeCompare(String(right.kind));
      return kindDiff || String(left.title || '').localeCompare(String(right.title || ''), 'zh-Hant-TW');
    });

    if (!ordered.length) {
      const empty = document.createElement('p');
      empty.className = 'integration-empty';
      empty.textContent = '會員目前沒有可調整的預約票券。';
      rows.appendChild(empty);
    }

    ordered.forEach((item) => {
      const selectionId = String(item?.selectionId || '');
      const key = selectionId ? `${item.kind}:${selectionId}` : '';
      const isCurrent = Boolean(key && currentKeys.has(key));
      const serviceBlocked = !serviceRequirementMet(item);
      const row = document.createElement('label');
      row.className = 'booking-admin-toggle';
      row.style.alignItems = 'flex-start';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isCurrent;
      checkbox.disabled = !isCurrent && (!selectionId || item.selectable !== true || serviceBlocked);
      if (selectionId) {
        checkbox.dataset.bookingBenefitKind = String(item.kind || '');
        checkbox.dataset.bookingBenefitId = selectionId;
      }
      if (item.invalidCurrent) checkbox.dataset.bookingBenefitInvalidCurrent = 'true';
      if (serviceBlocked) checkbox.dataset.bookingBenefitServiceBlocked = 'true';
      if (item.kind === 'points') {
        checkbox.dataset.bookingBenefitPointCard = String(item.cardId || item.cardTitle || '');
        checkbox.dataset.bookingBenefitPointCost = String(Math.max(0, Number(item.pointCost || 0)));
        checkbox.dataset.bookingBenefitPointBalance = String(Math.max(0, Number(item.pointBalance || 0)));
      }

      const copy = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = `${kindLabel[item.kind] || '票券'}｜${item.title || '預約票券'}`;
      const subtitle = document.createElement('small');
      subtitle.textContent = String(item.subtitle || (isCurrent ? '目前已選用' : ''));
      const condition = document.createElement('small');
      condition.textContent = serviceBlocked
        ? `不符合目前預約項目。 ${String(item.conditionLabel || '')}`.trim()
        : String(item.conditionLabel || '');
      copy.append(title);
      if (subtitle.textContent) copy.appendChild(subtitle);
      if (condition.textContent) copy.appendChild(condition);
      const disabledReason = String(item.disabledReason || '');
      if ((!selectionId || item.selectable !== true || serviceBlocked) && disabledReason) {
        const reason = document.createElement('small');
        reason.textContent = disabledReason;
        copy.appendChild(reason);
      }
      row.append(checkbox, copy);
      rows.appendChild(row);
    });

    const updateSummary = () => {
      const checked = [...form.querySelectorAll('[data-booking-benefit-id]:checked')];
      const pointCount = checked.filter((input) => input.dataset.bookingBenefitKind === 'points').length;
      const eventCount = checked.filter((input) => input.dataset.bookingBenefitKind === 'event').length;
      summary.textContent = `目前選擇：集點卡票券 ${pointCount} 張${pointLimit !== null ? ` / 當日可選 ${pointLimit}` : ' / 不限張數'}；活動票券 ${eventCount} 張${eventLimit !== null ? ` / 當日可選 ${eventLimit}` : ' / 不限張數'}。`;
    };
    form.querySelectorAll('input[type="checkbox"]').forEach((input) => input.addEventListener('change', updateSummary));
    updateSummary();

    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const selectedInputs = [...form.querySelectorAll('[data-booking-benefit-id]:checked')];
      const invalidCurrent = selectedInputs.find((input) => input.dataset.bookingBenefitInvalidCurrent === 'true');
      if (invalidCurrent) {
        return showMessage(form.querySelector('[data-modal-message]'), '目前已選用的其中一張票券已失效，請取消該票券後再儲存。', 'error');
      }
      const serviceBlocked = selectedInputs.find((input) => input.dataset.bookingBenefitServiceBlocked === 'true');
      if (serviceBlocked) {
        return showMessage(form.querySelector('[data-modal-message]'), '其中一張票券不符合目前預約項目限制，請取消該票券或先修改服務項目。', 'error');
      }

      const pointInputs = selectedInputs.filter((input) => input.dataset.bookingBenefitKind === 'points');
      const eventInputs = selectedInputs.filter((input) => input.dataset.bookingBenefitKind === 'event');
      if (pointLimit !== null && pointInputs.length > pointLimit) {
        return showMessage(form.querySelector('[data-modal-message]'), `集點卡票券當日最多可選 ${pointLimit} 張。`, 'error');
      }
      if (eventLimit !== null && eventInputs.length > eventLimit) {
        return showMessage(form.querySelector('[data-modal-message]'), `活動票券當日最多可選 ${eventLimit} 張。`, 'error');
      }

      const pointBudget = new Map();
      pointInputs.forEach((input) => {
        const card = String(input.dataset.bookingBenefitPointCard || '');
        const cost = Math.max(0, Number(input.dataset.bookingBenefitPointCost || 0));
        const balance = Math.max(0, Number(input.dataset.bookingBenefitPointBalance || 0));
        const currentBudget = pointBudget.get(card) || { required: 0, available: balance };
        currentBudget.required += cost;
        currentBudget.available = Math.min(currentBudget.available, balance);
        pointBudget.set(card, currentBudget);
      });
      if ([...pointBudget.values()].some((budget) => budget.required > budget.available)) {
        return showMessage(form.querySelector('[data-modal-message]'), '會員目前可用點數不足，請取消部分集點卡票券後再儲存。', 'error');
      }

      const benefits = selectedInputs.map((input) => ({
        kind: input.dataset.bookingBenefitKind,
        id: input.dataset.bookingBenefitId,
      }));
      const payload = { bookingId: freshBooking.bookingId, expectedUpdatedAt: freshBooking.updatedAt, benefits };
      if(!native){
        await runModalAction(() => operationsRequest('admin.booking.benefits.update',payload,true));
        return;
      }
      if(state.busy||!isOpen(form))return;
      if(!native.current()){closeModal(true);return;}
      const submit=form.querySelector('button[type="submit"]');
      const finishPending=window.AdminBookingUX?.begin?.();
      state.busy=true;
      submit.disabled=true;
      let mayRepeat=true;
      try {
        const saved=await window.NativeAdminWorkbench.request('admin.booking.benefits.update',payload);
        if(!native.selected()||!isOpen(form))return;
        if(saved?.booking?.bookingId!==booking.bookingId || typeof saved.booking.updatedAt!=='string' || !Number.isFinite(Date.parse(saved.booking.updatedAt)) ||
            saved.booking.updatedAt===booking.updatedAt)
          throw clientError('API_RESPONSE_UNCERTAIN','無法確認票券修改結果，請重新讀取預約，不要重送。');
        mayRepeat=false;
        closeModal(true);
        const fresh=await native.refresh();
        if(!native.selected())return;
        if(!fresh)native.invalidate();
        showMessage(els.bookingAdminQueueMessage,fresh?'已儲存預約票券。':'已儲存預約票券，請重新讀取目前的預約。',fresh?'success':'error');
      } catch(error){
        if(!native.selected()||!isOpen(form))return;
        if(['API_RESPONSE_UNCERTAIN','BOOKING_CONFLICT','BOOKING_NOT_FOUND','BOOKING_CANCELLATION_PENDING','INVALID_BOOKING_TRANSITION'].includes(error?.code)){
          mayRepeat=false;
          closeModal(true);
          native.invalidate();
          showMessage(els.bookingAdminQueueMessage,error?.message||'無法確認票券修改結果，請重新讀取。','error');
        }else if(rootQueueDenied(error)){mayRepeat=false;closeModal(true);}
        else showMessage(form.querySelector('[data-modal-message]'),error?.message||'無法儲存預約票券。','error');
      }finally{
        if(mayRepeat&&native.current()&&isOpen(form))submit.disabled=false;
        state.busy=false;
        finishPending?.();
      }
    });
  }

  // A completed snapshot is a receipt linked to an existing booking. Reuse
  // the normal correction editor and CAS transaction, never register again.
  let snapshotCorrectionLoading=false;
  window.BookingCompletedCorrection=Object.freeze({async openFromReceipt(target, origin) {
    const native=window.NativeAdminWorkbench;
    const scope=window.BusinessContext?.generation, navigation=state.snapshotCorrectionNavigationEpoch, rootQueue=state.rootQueueGeneration;
    const selected=()=>scope===window.BusinessContext?.generation && navigation===state.snapshotCorrectionNavigationEpoch &&
      !els.bookingPanel.hidden && !els.bookingPanel.classList.contains('hidden') && els.bookingTab.getAttribute('aria-selected')==='true' &&
      state.subtab==='queue' && state.queueMode==='accessible' && snapshotModeAllowed() && canConfigureBooking() && !parkedBooking() &&
      Boolean(origin?.selected?.()) && (!native || (rootQueue===state.rootQueueGeneration && Boolean(native.getSession())));
    const current=()=>selected() && Boolean(origin?.current?.());
    if (snapshotCorrectionLoading || state.busy || !current() || !els.bookingAdminCrudModal?.classList.contains('hidden')) return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(target?.bookingId||'') ||
      !Number.isFinite(Date.parse(target?.updatedAt)) || !Number.isInteger(target?.partySize) || target.partySize<1 || target.partySize>10)
      throw clientError('INVALID_BOOKING_ID','預約資料不完整，請重新讀取。');
    snapshotCorrectionLoading=true;
    try {
      let booking,group,request;
      if(native){
        const result=await native.request('admin.booking.record.detail',{bookingId:target.bookingId,expectedUpdatedAt:target.updatedAt});
        if(!current())return;
        if(result?.bookingId!==target.bookingId||result.updatedAt!==target.updatedAt||result.frontdeskReplacement!==false||
          result.contact?.bookingId!==target.bookingId||result.partySize!==target.partySize)
          throw clientError('BOOKING_CONFLICT','預約已更新或不適用，請重新讀取。');
        booking={bookingId:target.bookingId,updatedAt:target.updatedAt,status:'completed',bookingSource:'member',...result.contact};
        group=result.group;
        request=(action,payload)=>native.request(action,payload);
      }else{
        const data=await bookingRequest('admin.booking.bootstrap',{bookingId:target.bookingId});
        if(!current())return;
        booking=data?.bookings?.find(row=>row.bookingId===target.bookingId);
        if(booking?.updatedAt!==target.updatedAt||booking.status!=='completed'||booking.bookingSource!=='member'||booking.frontdeskReplacement===true||!booking.memberId)
          throw clientError('BOOKING_CONFLICT','預約已更新或不適用，請重新讀取。');
        const details=await groupDetailsRequest('admin.booking.group.details',{bookingIds:[target.bookingId]});
        if(!current())return;
        group=details?.bookingGroups?.[target.bookingId];
        const session=await context();
        if(!current())return;
        const expectedScope={generation:scope,business:session.config.business,idToken:session.idToken};
        request=(action,payload,write)=>requestFunction('booking-admin-operations',action,payload,write,expectedScope);
      }
      if(!current()||!els.bookingAdminCrudModal.classList.contains('hidden'))return;
      const people=group?.participants;
      if(!Array.isArray(people)||group.partySize!==target.partySize||people.length!==target.partySize||
        new Set(people.map(p=>p.position)).size!==target.partySize||people.some(p=>!Number.isInteger(p.position)||p.position<1||p.position>target.partySize||!Array.isArray(p.items)))
        throw clientError('API_RESPONSE_ERROR','預約人資料不完整，請重新讀取。');
      openCompletedBookingModal(booking,group,{snapshot:true,current,selected,request,refresh:origin.refresh,invalidate:origin.invalidate});
    }finally{snapshotCorrectionLoading=false;}
  }});

  function completedCorrectionPreview(adjustment, ownerId) {
    const {before, after, serviceMinutesDelta, pointDeltas=[]} = adjustment;
    const signed = n => (n >= 0 ? '+' : '') + n;
    const lines = [`服務對象的會員服務時間：${before.serviceMinutes} → ${after.serviceMinutes} 分鐘（差額 ${signed(serviceMinutesDelta)}）`];
    if (Number(before.friendRewardMinutes || 0) !== Number(after.friendRewardMinutes || 0))
      lines.push(`代預約會員的獎勵時間：${before.friendRewardMinutes} → ${after.friendRewardMinutes} 分鐘`);

    // These aliases are local to this preview. The frozen settlement, not the
    // current roster or the order of returned entries, determines each match.
    const aliases = new Map();
    const original = before.additionalNormalRewards;
    const revised = after.additionalNormalRewards;
    if (original !== undefined || revised !== undefined) {
      const invalid = () => { throw clientError('API_RESPONSE_ERROR','無法確認同行會員的補正差額，請重新讀取。'); };
      if (!Array.isArray(original) || !Array.isArray(revised) || original.length !== revised.length) invalid();
      const participants = new Set();
      for (const row of original) {
        if (typeof row?.memberId !== 'string' || !row.memberId.trim() || row.memberId === ownerId ||
            typeof row.participantId !== 'string' || !row.participantId.trim() ||
            aliases.has(row.memberId) || participants.has(row.participantId)) invalid();
        const next = revised.find(item => item?.memberId === row.memberId && item.participantId === row.participantId);
        if (!next || ![row.serviceMinutes,next.serviceMinutes].every(n => Number.isSafeInteger(n) && n >= 0)) invalid();
        const label = '同行會員 ' + (aliases.size + 1);
        aliases.set(row.memberId,label);
        participants.add(row.participantId);
        lines.push(`${label} 的會員服務時間：${row.serviceMinutes} → ${next.serviceMinutes} 分鐘（差額 ${signed(next.serviceMinutes-row.serviceMinutes)}）`);
      }
    }
    for (const item of pointDeltas) {
      const label = aliases.get(item.memberId) || (item.memberId === ownerId ? '預約會員' : '服務對象');
      lines.push(`${label} · ${item.cardTitle}：${signed(item.delta)} 點`);
    }
    const friend = adjustment.friendBookingBonusMinutesDelta;
    const companion = adjustment.companionBookingBonusMinutesDelta;
    if (Number.isInteger(friend) && friend !== 0) lines.push(`回饋好友時數：${signed(friend)} 分鐘`);
    if (Number.isInteger(companion) && companion !== 0) lines.push(`好友同行加贈時數：${signed(companion)} 分鐘`);
    return lines.join('\n');
  }

  function openCompletedBookingModal(booking, group, native = null) {
    els.bookingAdminCrudModalTitle.textContent = '更正已完成訂單';
    els.bookingAdminCrudModalBody.innerHTML = '<form class="booking-admin-form booking-participant-items-form"><p>填寫每位客人的實際項目與分鐘。系統會預覽點數及會員服務時間的差額，確認後追加補正紀錄。</p><fieldset data-correction-fields><div data-correction-people></div><label>更正原因<input data-correction-reason required maxlength="500"></label></fieldset><div data-correction-preview role="status" aria-live="polite"></div><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">預覽並確認補正</button></div></form>';
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    if(native){form.dataset.nativeBookingCorrection='true';if(native.snapshot)form.dataset.snapshotBookingCorrection='true';nativeCorrectionCurrent=native.current;}
    const applicable=()=>!native||(native.current()&&form.isConnected&&!els.bookingAdminCrudModal.classList.contains('hidden'));
    const request=(action,payload,mutation)=>native
      ? (native.request ? native.request(action,payload,mutation) : window.NativeAdminWorkbench.request(action,payload))
      : operationsRequest(action,payload,mutation);
    const people = group?.participants?.length ? group.participants : [{position:1,items:booking.items || []}];
    let requestId = '';
    people.forEach((person,index) => {
      const section = document.createElement('fieldset'); section.dataset.correctionPosition = person.position || index+1;
      const legend = document.createElement('legend'); legend.textContent = `第 ${index+1} 位${person.friendName ? ' · ' + person.friendName : ''} · ${person.technicianName || '現場安排'}`; section.append(legend);
      const existing = new Map((person.items || []).map(item => [item.serviceId,item]));
      const services = new Map((state.catalog.services || []).map(service => [service.serviceId,service]));
      for (const item of person.items || []) if (!services.has(item.serviceId)) services.set(item.serviceId,{serviceId:item.serviceId,title:item.serviceTitle,durationMinutes:item.unitDurationMinutes});
      const editableRows = [];
      const editor = document.createElement('div');
      services.forEach(service => {
        if (service.serviceId === STORE_SERVICE_ID) return;
        const old = existing.get(service.serviceId);
        const row = document.createElement('div'); row.className='booking-admin-toggle';
        const check = document.createElement('input'); check.type='checkbox'; check.dataset.correctionService=service.serviceId; check.checked=Boolean(old);
        const title = document.createElement('span'); title.textContent=service.title || old?.serviceTitle || '服務項目';
        const minutes = document.createElement('input'); minutes.type='number'; minutes.min='1'; minutes.max='720'; minutes.step='1'; minutes.dataset.correctionMinutes=''; minutes.value=String(old?.unitDurationMinutes || service.durationMinutes || 30); minutes.setAttribute('aria-label',`${title.textContent} 實際分鐘`);
        const quantity = document.createElement('select'); quantity.dataset.correctionQuantity=''; quantity.append(new Option('1 份','1'),new Option('2 份','2')); quantity.value=String(old?.quantity || 1); quantity.setAttribute('aria-label',`${title.textContent} 數量`);
        const sync=()=>{minutes.disabled=quantity.disabled=!check.checked;}; check.addEventListener('change',sync); sync();
        row.append(check,title,minutes,quantity);
        editableRows.push({category:service.serviceType || old?.serviceType || '其他',title:title.textContent,service,row,check});
      });
      section.append(editor);
      window.BookingServiceCategoryPicker.mountEditableRows(editor,editableRows,index, (state.catalog.serviceTypes || []).map(type => type.name));
      form.querySelector('[data-correction-people]').append(section);
    });
    form.addEventListener('input',()=>{requestId='';form.querySelector('[data-correction-preview]').textContent='';});
    form.querySelector('[data-cancel]').addEventListener('click',closeModal);
    form.addEventListener('submit',async event=>{
      event.preventDefault(); if(state.busy||!applicable()) return;
      const participants=[...form.querySelectorAll('[data-correction-position]')].map(section=>({position:Number(section.dataset.correctionPosition),items:[...section.querySelectorAll('[data-correction-service]:checked')].sort((a,b)=>Number(a.dataset.editableOrder)-Number(b.dataset.editableOrder)).map(check=>({serviceId:check.dataset.correctionService,minutes:Number(check.parentElement.querySelector('[data-correction-minutes]').value),quantity:Number(check.parentElement.querySelector('[data-correction-quantity]').value)}))}));
      const reason=form.querySelector('[data-correction-reason]').value.trim();
      const payload={bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,participants,reason,requestId:requestId||(requestId='correction_'+crypto.randomUUID().replaceAll('-',''))};
      const fields=form.querySelector('[data-correction-fields]'); fields.disabled=true; state.busy=true;
      const submit=form.querySelector('button[type="submit"]');
      if(native)submit.disabled=true;
      let retry=true;
      try {
        const result=await request('admin.booking.completed.preview',payload);
        if(!applicable())return;
        const {adjustment}=result;
        if(native&&(result.booking?.bookingId!==booking.bookingId||result.booking.updatedAt!==booking.updatedAt||result.booking.status!=='completed'||
            typeof result.booking.memberId!=='string'||!result.booking.memberId||!Number.isFinite(adjustment?.before?.serviceMinutes)||!Number.isFinite(adjustment?.after?.serviceMinutes)||
            !Number.isFinite(adjustment.serviceMinutesDelta)))
          throw clientError('API_RESPONSE_ERROR','無法確認補正預覽，請重新讀取。');
        const confirmation=completedCorrectionPreview(adjustment,native?result.booking.memberId:booking.memberId);
        form.querySelector('[data-correction-preview]').textContent=confirmation;
        if (!window.confirm(`${confirmation}\n\n原因：${reason}\n確認追加補正？`)) return;
        if(!applicable())return;
        const saved=await request('admin.booking.completed.correct',{...payload,expectedPreview:adjustment},true);
        if(!native){closeModal(true);await refreshAll(true);return;}
        if(!applicable())return;
        if(saved?.booking?.bookingId!==booking.bookingId||saved.booking.status!=='completed'||saved.booking.updatedAt===booking.updatedAt||
            typeof saved.booking.updatedAt!=='string'||!Number.isFinite(Date.parse(saved.booking.updatedAt)))
          throw clientError('API_RESPONSE_UNCERTAIN','無法確認補正結果，請重新讀取，不要重送。');
        retry=false;
        closeModal(true);
        const refreshed=await native.refresh();
        if(native.selected())
          showMessage(els.bookingAdminQueueMessage,refreshed?'已追加補正紀錄。':'已追加補正紀錄，請重新讀取預約。',refreshed?'success':'error');
      } catch(error) {
        if(!applicable())return;
        if(native&&([401,403].includes(error?.status)||(native.snapshot&&['AUTH_REQUIRED','ADMIN_REQUIRED','BUSINESS_FORBIDDEN','FEATURE_DISABLED','PLATFORM_FEATURE_DISABLED'].includes(error?.code)))){
          retry=false;
          if(window.NativeAdminWorkbench&&[401,403].includes(error?.status))rootQueueDenied(error);
          else {closeModal(true);native.invalidate();showMessage(els.bookingAdminQueueMessage,error?.message||'預約權限已變更，請重新讀取。','error');}
          return;
        }
        if(native&&['API_RESPONSE_UNCERTAIN','BOOKING_CONFLICT','BOOKING_NOT_FOUND','INVALID_BOOKING_TRANSITION'].includes(error?.code)){
          retry=false;
          closeModal(true);
          native.invalidate();
          showMessage(els.bookingAdminQueueMessage,error?.message||'無法確認補正結果，請重新讀取。','error');
          return;
        }
        showMessage(form.querySelector('[data-modal-message]'),error?.message||'無法補正，請重新整理後確認。','error');
      } finally {state.busy=false;fields.disabled=false;if(native&&retry&&applicable())submit.disabled=false;}
    });
    if(showModal()===false&&native)closeModal(true);
  }


  function technicianOffersService(technician, gender, service) {
    const ids = technician?.allowedServiceIds ?? technician?.allowed_service_ids;
    return Boolean(technician) && (!Array.isArray(ids) || ids.some(id => String(id) === String(service.serviceId))) &&
      !(gender === 'female' && technician.gender !== 'female' && service.femaleRequiresFemaleTechnician === true);
  }

  function canBookForMember() {
    const workspace=window.BusinessWorkspace;
    return workspace?.allows('membership','booking')===true && workspace.canReadMemberRecords?.()===true &&
      workspace.canCancelBooking?.()===true && !parkedBooking();
  }

  function proxyAccessDenied(error) {
    return [401,403].includes(error?.status)||['BUSINESS_FORBIDDEN','ADMIN_REQUIRED','OPERATOR_ACTION_FORBIDDEN'].includes(error?.code);
  }

  function clearProxyAccess() {
    const form=els.bookingAdminCrudModalBody?.querySelector('[data-phone-booking-form]');
    if(!form)return;
    if(form.querySelector('[data-phone-surname]'))form.querySelector('[data-booking-identity]')?.remove();
    else closeModal(true);
  }
  function closeRegistration() {
    if(els.bookingAdminCrudModalBody?.querySelector('[data-phone-booking-form]'))closeModal(true);
  }
  window.addEventListener('member-admin-session-cleared',closeRegistration);
  window.addEventListener('member-admin-session-ready',closeRegistration);

  function bookingIdentityButtons(mode) {
    return '<div data-booking-identity role="group" aria-label="預約人身分">'+
      '<button class="button button-outline" type="button" data-proxy-select aria-pressed="'+(mode==='member')+'">既有會員</button>'+
      '<button class="button button-outline" type="button" data-guest-select aria-pressed="'+(mode==='guest')+'">非會員登記</button></div>';
  }

  // A new form owns every identity and selection. Removed forms must never
  // accept a late page, member profile or time quote from the previous one.
  function bindBookingIdentity(form,current) {
    const identity=form.querySelector('[data-booking-identity]');
    if(!identity)return;
    identity.addEventListener('click',event=>{
      const button=event.target.closest('button');
      if(!button||button.getAttribute('aria-pressed')==='true'||state.busy||!form.isConnected||!current())return;
      openPhoneBookingModal(button.hasAttribute('data-proxy-select')?'member':'guest');
    });
    form.querySelector('[data-reselect-member]')?.addEventListener('click',()=>{
      if(!state.busy&&form.isConnected&&current())openPhoneBookingModal('member',null,true);
    });
  }

  function openBookingIdentity(mode,request,current,expanded) {
    const memberMode=mode==='member';
    els.bookingAdminCrudModalTitle.textContent='登記預約';
    els.bookingAdminCrudModalBody.innerHTML=[
      '<form class="booking-admin-form booking-phone-form" data-phone-booking-form>',
      bookingIdentityButtons(mode),
      memberMode?
        '<div data-member-picker><button type="button" class="button button-outline" data-member-toggle aria-controls="bookingMemberChoices" aria-expanded="false">請選擇會員</button>'+
        '<div id="bookingMemberChoices" hidden><div data-member-results role="group" aria-label="本店可預約會員"></div>'+
        '<p role="status" class="booking-phone-help"></p><button type="button" class="button button-outline" data-load-more hidden>載入更多會員</button></div></div>':
        '<p class="booking-phone-help">請先選擇預約人身分。</p>',
      '<div class="booking-admin-modal-actions"><button type="button" class="button button-outline" data-cancel>取消</button></div></form>',
    ].join('');
    const form=els.bookingAdminCrudModalBody.querySelector('[data-phone-booking-form]');
    if(window.NativeAdminWorkbench)form.setAttribute('data-native-phone-registration','');
    form.addEventListener('submit',event=>event.preventDefault());
    form.querySelector('[data-cancel]').addEventListener('click',()=>closeModal());
    bindBookingIdentity(form,current);
    if(!showModal())return;
    if(!memberMode){
      // Let the shared dialog observer remember the opener before moving focus.
      queueMicrotask(()=>{
        if(form.isConnected)form.querySelector('[data-proxy-select]').focus({preventScroll:true});
      });
      return;
    }

    const toggle=form.querySelector('[data-member-toggle]');
    const panel=document.getElementById(toggle.getAttribute('aria-controls'));
    const list=form.querySelector('[data-member-results]');
    const hint=form.querySelector('[role=status]');
    const more=form.querySelector('[data-load-more]');
    const live=()=>form.isConnected&&!els.bookingAdminCrudModal.classList.contains('hidden')&&current();
    const seen=new Set();
    let cursor,loading=false,choosing=false,failed=false,pageVersion=0;
    const label=m=>(m.displayName?.trim()||'會員')+'（'+m.memberCode.trim().toUpperCase()+'）';
    const valid=m=>typeof m?.memberId==='string'&&m.memberId&&typeof m.memberCode==='string'&&m.memberCode.trim();
    async function choose(row) {
      if(!live()||state.busy||choosing||panel.hidden)return;
      choosing=true;
      ++pageVersion;
      loading=false;
      more.disabled=false;
      toggle.disabled=true;
      list.inert=true;
      more.hidden=true;
      hint.textContent='正在確認會員預約資格…';
      try {
        const result=await request('members',{memberId:row.memberId});
        if(!live())return;
        const member=result.members?.[0];
        if(!valid(member)||result.members.length!==1||member.memberId!==row.memberId||
           !['mr','ms'].includes(member.salutation)||!Array.isArray(result.activeTechnicianIds)){
          throw clientError('PROXY_MEMBER_UNAVAILABLE','無法確認會員資格。');
        }
        openPhoneBookingModal('member',{...member,label:label(member),activeTechnicianIds:result.activeTechnicianIds});
      } catch(error) {
        if(!live())return;
        if(proxyAccessDenied(error))return closeModal(true);
        choosing=false;
        toggle.disabled=false;
        list.inert=false;
        list.replaceChildren();
        seen.clear();
        cursor=undefined;
        failed=true;
        hint.textContent=error?.code==='PROXY_MEMBER_UNAVAILABLE'?'此會員已不符合預約資格，請重新載入名單。':'無法確認會員資格，請重新載入名單。';
        more.textContent='重新載入';
        more.hidden=false;
        more.focus();
      }
    }
    async function loadPage() {
      if(!live()||panel.hidden||loading||choosing||cursor===null)return;
      const version=++pageVersion;
      const focusNext=document.activeElement===more;
      loading=true;
      failed=false;
      more.disabled=true;
      hint.textContent='正在載入會員…';
      try {
        const result=await request('members',{page:true,...(cursor?{after:cursor}:{})});
        if(!live()||version!==pageVersion)return;
        const {members,nextCursor}=result;
        if(!Array.isArray(members)||!members.every(valid)||
           (nextCursor!==null&&(typeof nextCursor!=='string'||!nextCursor||nextCursor===cursor||!members.length)))
          throw clientError('INVALID_MEMBER_PAGE','會員名單格式錯誤。');
        const batch=document.createDocumentFragment();
        for(const row of members){
          if(seen.has(row.memberId))continue;
          const option=document.createElement('button');
          option.type='button';
          option.textContent=label(row);
          option.addEventListener('click',()=>choose(row));
          batch.append(option);
          seen.add(row.memberId);
        }
        const first=batch.firstElementChild;
        list.append(batch);
        cursor=nextCursor;
        more.textContent='載入更多會員';
        more.hidden=cursor===null;
        hint.textContent=seen.size?(cursor?'往下捲動可載入更多會員。':'已顯示全部 '+seen.size+' 位會員。'):'本店目前沒有符合預約資格的會員。';
        if(!panel.hidden&&focusNext&&document.activeElement===document.body)first?.focus();
      } catch(error) {
        if(!live()||version!==pageVersion)return;
        if(proxyAccessDenied(error))return closeModal(true);
        failed=true;
        hint.textContent='無法載入會員名單，請重試。';
        more.hidden=false;
        more.textContent='重新載入';
      } finally {
        if(version===pageVersion){
          loading=false;
          more.disabled=false;
        }
      }
    }
    function setExpanded(open) {
      if(!live()||choosing)return;
      panel.hidden=!open;
      toggle.setAttribute('aria-expanded',String(open));
      if(open&&cursor===undefined&&!failed)void loadPage();
    }
    toggle.addEventListener('click',()=>setExpanded(panel.hidden));
    more.addEventListener('click',loadPage);
    list.addEventListener('scroll',()=>{
      if(!failed&&list.scrollTop+list.clientHeight>=list.scrollHeight-48)void loadPage();
    },{passive:true});
    form.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!panel.hidden&&!choosing){
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        toggle.focus();
      }else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        if(event.target!==toggle&&!list.contains(event.target))return;
        event.preventDefault();
        if(panel.hidden)setExpanded(true);
        const next=event.target===toggle?list.firstElementChild:
          event.key==='ArrowDown'?event.target.nextElementSibling:event.target.previousElementSibling||toggle;
        next?.focus();
      }
    });
    toggle.focus({preventScroll:true});
    if(expanded)setExpanded(true);
  }

  function openPhoneBookingModal(mode='',member=null,expanded=false) {
    const native = window.NativeAdminWorkbench;
    const scope = window.BusinessContext?.generation;
    const queueGeneration = state.rootQueueGeneration;
    const nativeCurrent = () => !native || (rootBookingQueueVisible() && Boolean(native.getSession()) &&
      scope === window.BusinessContext?.generation && queueGeneration === state.rootQueueGeneration);
    if ((!mode && els.bookingAdminPhoneCreateButton.disabled) || !canConfigureBooking() || parkedBooking() || !nativeCurrent()) return;
    const source=window.MemberAdminSession?.get?.();
    const expectedScope={native,generation:scope,business:source?.config?.business,idToken:source?.idToken};
    const proxyCurrent=()=>nativeCurrent()&&canBookForMember()&&scope===window.BusinessContext?.generation&&
      expectedScope.idToken===window.MemberAdminSession?.get?.()?.idToken&&
      expectedScope.business===window.MemberAdminSession?.get?.()?.config?.business;
    const proxyRequest=(operation,payload)=>requestFunction('booking-api','admin.booking.proxy.'+operation,payload,operation==='create',expectedScope);
    if(mode==='member'&&!proxyCurrent())return;
    phoneRequiredGuard?.clear();
    phoneMissingFields=undefined;
    els.bookingAdminCrudModal.querySelector('.booking-admin-modal-card').scrollTop=0;
    if(!member&&mode!=='guest'&&proxyCurrent())return openBookingIdentity(mode,proxyRequest,proxyCurrent,expanded);
    const services = (state.catalog.services || []).filter((service) =>
      service.isActive !== false && service.serviceId && service.serviceId !== STORE_SERVICE_ID
    );
    const localParts = {};
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date()).forEach((part) => {
      if (part.type !== 'literal') localParts[part.type] = part.value;
    });
    const today = localParts.year + '-' + localParts.month + '-' + localParts.day;
    const settings = {...state.booking.settings};
    if(member&&typeof member.requirePrimaryTechnician==='boolean')settings.requirePrimaryTechnician=member.requirePrimaryTechnician;
    const addDays = (value, count) => {
      const date = new Date(value + 'T00:00:00Z');
      date.setUTCDate(date.getUTCDate() + Number(count || 0));
      return date.toISOString().slice(0, 10);
    };
    const roster = !!member || settings.technicianHoursEnabled === true;
    const primaryId = state.booking.primaryTechnicianId;
    const modernDesignation = Array.isArray(settings.primaryTechnicianIds);
    const designationIds = modernDesignation
      ? [...new Set(settings.primaryTechnicianIds.filter(id => typeof id === 'string' && id))]
      : [primaryId].filter(Boolean);
    const designationLabel = '活動專屬技師';
    const maxPeople = Math.min(10, Math.max(1, Number(settings.maxPartySize) || 1));
    const restricted=member&&member.allowedTechnicianIds!==null;
    const technicians = (state.booking.technicians || []).filter(tech => {
      const id=tech.technicianId||tech.id;
      return tech.isActive!==false&&(!member||(member.activeTechnicianIds.includes(id)&&
        (!restricted||member.allowedTechnicianIds?.includes(id))));
    });
    if(member&&!designationIds.length)settings.requirePrimaryTechnician=false;
    const minDate = member?.earliestBookingDate || addDays(today, Number(settings.minAdvanceDays || 0));
    const maxAdvance = Number(settings.maxAdvanceDays || 0);
    const maxAttr = maxAdvance > 0 ? ' max="' + addDays(today, maxAdvance) + '"' : '';

    const serviceControls = '<p data-phone-service-message class="form-message hidden" role="status" aria-live="polite"></p>' +
      '<div data-phone-duplicate-actions hidden></div><div data-phone-service-picker class="booking-phone-service-picker service-picker"></div>';
    const serviceMarkup = '<div class="booking-phone-service-stack" data-phone-person-services>' +
        '<fieldset class="service-picker-fieldset"><legend data-phone-service-target tabindex="-1">可選預約項目</legend>' +
        serviceControls + '</fieldset><fieldset class="selected-service-fieldset"><legend>目前選擇</legend>' +
        '<div data-phone-selected-list class="booking-phone-selected-list"></div></fieldset></div>';
    if(member)els.bookingAdminCrudModalTitle.textContent='登記預約申請';
    else els.bookingAdminCrudModalTitle.textContent = '登記預約';
    els.bookingAdminCrudModalBody.innerHTML = [
      '<form class="booking-admin-form booking-phone-form" data-phone-booking-form>',
      proxyCurrent()?bookingIdentityButtons(member?'member':'guest'):'',
      member?'<button data-reselect-member type="button" class="button button-outline">重選會員</button>':'',
      member?'<p class="booking-admin-time">代約會員 <strong data-proxy-member></strong>。送出後等待確認，不會替會員使用票券。</p>':
      '<p class="booking-admin-time">比照用戶端選擇預約項目及開始時段。灰色表示已被預約、已過期或不可使用；必須取消原預約後才會開放。新登記不建立 LINE 會員、點數或票券。</p>',
      roster ? '<fieldset class="booking-phone-fieldset"><legend>預約人與技師</legend>' +
        '<p class="booking-phone-help">逐位選好技師與項目，再選所有人共同開始的時間。</p>' +
        '<div data-phone-people></div><button class="button button-outline" type="button" data-phone-add-person>新增預約人</button></fieldset>' : '',
      roster ? '' : serviceMarkup,
      '<fieldset class="booking-phone-fieldset"><legend>服務時間</legend>',
      '<p data-phone-duration class="booking-phone-duration" role="status" aria-live="polite">請先選擇預約項目。</p></fieldset>',
      '<label class="booking-phone-date-field">預約日期<input data-phone-date type="date" min="' + minDate + '"' + maxAttr + ' value="' + minDate + '" required></label>',
      '<fieldset class="booking-phone-fieldset"><legend>可預約時間</legend>',
      '<p data-phone-slot-hint class="booking-phone-help" role="status" aria-live="polite">請先選擇預約項目。</p>',
      '<div data-phone-slot-grid class="booking-phone-slot-grid" role="group" aria-label="登記預約可選開始時段"></div></fieldset>',
      member?'':'<label>客人姓氏（選填）<input data-phone-surname type="text" maxlength="40" autocomplete="off" placeholder="例如：陳"></label>',
      '<label>稱謂<select data-phone-salutation required><option value="mr">先生</option><option value="ms">小姐</option></select></label>',
      '<label>管理端備註（選填）<textarea data-phone-note maxlength="500" rows="2"></textarea></label>',
      '<div data-modal-message class="form-message hidden"></div>',
      '<div class="booking-admin-modal-actions">',
      '<button data-cancel class="button button-outline" type="button">取消</button>',
      '<button class="button button-dark" type="submit" disabled>'+(member?'送出登記預約申請':'確認登記')+'</button></div></form>',
    ].join('');
    const form = els.bookingAdminCrudModalBody.querySelector('[data-phone-booking-form]');
    if (native) form.setAttribute('data-native-phone-registration','');
    const durationLabel = form.querySelector('[data-phone-duration]');
    const dateInput = form.querySelector('[data-phone-date]');
    const slotGrid = form.querySelector('[data-phone-slot-grid]');
    const slotHint = form.querySelector('[data-phone-slot-hint]');
    const submit = form.querySelector('button[type="submit"]');
    const message = form.querySelector('[data-modal-message]');
    const salutationInput = form.querySelector('[data-phone-salutation]');
    bindBookingIdentity(form,proxyCurrent);
    if(member){
      form.querySelector('[data-proxy-member]').textContent=member.label;
      salutationInput.value=member.salutation;
      salutationInput.disabled=true;
      if(member.latestBookingDate)dateInput.max=member.latestBookingDate;
      else dateInput.removeAttribute('max');
    }
    const makePerson = (gender, technician = '') => ({ gender, technician, items: new Map() });
    const activeDesignations = technicians.filter(tech => designationIds.includes(String(tech.technicianId || tech.id || '')));
    const fixedDesignationId = designationIds.length === 1 && activeDesignations.length === 1
      ? String(activeDesignations[0].technicianId || activeDesignations[0].id || '') : '';
    const people = [makePerson(member?.salutation==='ms'?'female':'male', roster ? fixedDesignationId : '')];
    const selected = people[0].items;
    const genderPending = person => Boolean(person && people.length > 1 && !['male', 'female'].includes(person.gender));
    const salutationLabel = salutationInput.closest('label');
    const peopleList = form.querySelector('[data-phone-people]');
    const addPerson = form.querySelector('[data-phone-add-person]');
    const personServices = person => services.filter(service => person.items.has(service.serviceId));
    const requiresFemale = person => person.gender === 'female' &&
      personServices(person).some(service => service.femaleRequiresFemaleTechnician === true);
    const defaultGender = () => salutationInput.value === 'ms' ? 'female' : 'male';
    const techId = tech => String(tech.technicianId || tech.id || '');
    const isOnsite = value => value === '$onsite' || value === '$onsiteFemale';
    const singlePrimaryRequired = (person=people[0]) => roster && settings.requirePrimaryTechnician === true &&
      (member?person===people[0]:people.length===1);
    const onsitePermitted=person=>!restricted||(person!==people[0]&&designationIds.includes(people[0]?.technician)&&
      (settings.requirePrimaryTechnician===true||member.requirePrimaryTechnician===false));
    const soleDesignation = () => designationIds.length <= 1;
    const primaryStaff = activeDesignations.find(tech => techId(tech) === fixedDesignationId);
    const selectedPrimaryStaff = person => activeDesignations.find(tech => techId(tech) === person?.technician) || primaryStaff;
    const serviceAllowedForPerson = (person, service) => !person || (member && person.technician && !isOnsite(person.technician)
      ? technicianOffersService(technicians.find(t=>techId(t)===person.technician),person.gender,service)
      : !singlePrimaryRequired(person) ||
      (selectedPrimaryStaff(person)
        ? technicianOffersService(selectedPrimaryStaff(person), person.gender, service)
        : modernDesignation && !soleDesignation() && activeDesignations.some(tech => technicianOffersService(tech, person.gender, service))));
    function discardIncompatiblePrimaryServices(person) {
      const staff = selectedPrimaryStaff(person);
      if (!staff) return false;
      let removed = false;
      for (const service of personServices(person)) {
        if (!technicianOffersService(staff, person.gender, service)) {
          person.items.delete(service.serviceId);
          removed = true;
        }
      }
      if (removed && !personServices(person).some(service => !service.requiresCompanionService)) {
        for (const service of personServices(person)) person.items.delete(service.serviceId);
      }
      if (removed) person.picker?.render();
      return removed;
    }
    const availableStaff = person => technicians.filter(tech => {
      const id = techId(tech);
      const ids = tech.allowedServiceIds ?? tech.allowed_service_ids;
      return id && (!requiresFemale(person) || tech.gender === 'female') &&
        (!Array.isArray(ids) || [...person.items.keys()].every(service => ids.includes(service)));
    });

    function updatePeople() {
      if (!roster) return;
      const focused = document.activeElement;
      const focusIndex = Array.from(peopleList.children).indexOf(focused?.closest('[data-phone-participant]'));
      const focusKey = focused?.dataset.phoneFocus;
      peopleList.replaceChildren();
      people.forEach((person, index) => {
        const row = document.createElement('div');
        row.dataset.phoneParticipant = String(index + 1);
        row.className = 'booking-phone-participant';
        const summary = document.createElement('span');
        const label = document.createElement('strong');
        label.textContent = '第 ' + (index + 1) + ' 位預約人';
        const identity = document.createElement('small');
        identity.textContent = '依序選擇性別、技師和服務';
        summary.append(label, identity);
        row.appendChild(summary);
        const putOption = (select, value, text, disabled = false) => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          option.disabled = disabled;
          select.appendChild(option);
        };
        if (index) {
          const gender = document.createElement('select');
          gender.dataset.phoneFocus = 'gender';
          gender.setAttribute('aria-label', '第 ' + (index + 1) + ' 位預約人的性別');
          putOption(gender, '', '請選擇性別');
          putOption(gender, 'male', '男');
          putOption(gender, 'female', '女');
          gender.value = person.gender;
          gender.addEventListener('change', () => {
            person.gender = gender.value;
            updatePeople();
            refreshSlots();
          });
          row.appendChild(gender);
        } else {
          row.appendChild(salutationLabel);
        }
        const staff = document.createElement('select');
        staff.dataset.phoneTechnician = '';
        staff.dataset.phoneFocus = 'technician';
        staff.setAttribute('aria-label', '第 ' + (index + 1) + ' 位預約人的技師');
        const designatedOnly = singlePrimaryRequired(person);
        const locked = designatedOnly && soleDesignation();
        if (!locked) {
          putOption(staff, '', designatedOnly ? '請選擇' + designationLabel : '請選擇技師');
          if (designatedOnly && person.technician && !designationIds.includes(person.technician)) person.technician = '';
        } else person.technician = primaryStaff ? fixedDesignationId : '';
        const female = requiresFemale(person);
        const onsiteValue = female ? '$onsiteFemale' : '$onsite';
        const onsiteAllowed = onsitePermitted(person) && (female ? settings.allowMemberOnsiteFemale === true : settings.allowMemberOnsiteGeneral === true);
        if (isOnsite(person.technician) && person.technician !== onsiteValue) person.technician = onsiteAllowed ? onsiteValue : '';
        if (!designatedOnly && onsiteAllowed) putOption(staff, onsiteValue, female ? '現場安排女技師' : '現場安排');
        const staffChoices = locked ? (primaryStaff ? [primaryStaff] : []) :
          availableStaff(person).filter(tech => !designatedOnly || designationIds.includes(techId(tech)));
        for (const tech of staffChoices) {
          const id = techId(tech);
          const gender = tech.gender === 'male' ? '（男）' : tech.gender === 'female' ? '（女）' : '';
          const taken = people.some(other => other !== person && other.technician === id);
          const primary = designationIds.includes(id) ? '（' + designationLabel + '）' : '';
          putOption(staff, id, String(tech.name || '技師') + gender + primary + (taken ? '，另一位已選' : ''), taken);
        }
        if (person.technician && !Array.from(staff.options).some(option => option.value === person.technician)) {
          putOption(staff, person.technician, '原選技師或現場安排不符合規則，請重選', true);
        }
        if (designatedOnly && !staffChoices.length) putOption(staff, '', designationLabel + '目前無法預約');
        staff.value = person.technician;
        staff.disabled = locked || genderPending(person);
        staff.addEventListener('change', () => {
          if (genderPending(person)) return;
          person.technician = staff.value;
          updatePeople();
          refreshSlots();
        });
        if (person.primaryChangeNotice) {
          const notice = document.createElement('p');
          notice.dataset.phonePrimaryNotice = '';
          notice.className = 'booking-required-scroll-notice';
          notice.setAttribute('role', 'status');
          notice.tabIndex = -1;
          notice.textContent = person.primaryChangeNotice;
          staff.classList.add('booking-required-field-outline');
          row.appendChild(notice);
        }
        if (genderPending(person)) {
          const hint = document.createElement('p');
          hint.className = 'booking-phone-help';
          hint.textContent = '請先選擇此位預約人性別，再選擇技師及服務項目。';
          row.appendChild(hint);
        }
        row.appendChild(staff);
        if (!person.picker) {
          const template = document.createElement('template');
          template.innerHTML = serviceMarkup;
          const section = template.content.firstElementChild;
          row.appendChild(section);
          person.picker = mountPhoneServicePicker(section, person.items, person);
          person.picker.render();
        } else {
          row.appendChild(person.picker.section);
          person.picker.renderCatalog();
        }
        for (const fieldset of person.picker.section.querySelectorAll('fieldset')) fieldset.disabled = genderPending(person);
        if (index) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'button button-outline';
          remove.textContent = '移除這位';
          remove.setAttribute('aria-label', '移除第 ' + (index + 1) + ' 位預約人');
          remove.addEventListener('click', () => {
            const removedPrimary = settings.requirePrimaryTechnician === true && designationIds.includes(person.technician);
            people.splice(index, 1);
            const first = people[0];
            if (removedPrimary && !people.some(guest => designationIds.includes(guest.technician))) {
              if (soleDesignation()) {
                first.technician = primaryStaff ? fixedDesignationId : '';
                const removedItems = discardIncompatiblePrimaryServices(first);
                first.primaryChangeNotice = primaryStaff
                  ? '第一位已改為' + designationLabel + '。' + (removedItems ? '已移除不符合的服務，請重新選擇。' : '請重新選擇預約時段。')
                  : designationLabel + '目前不可預約，請確認技師設定。';
              } else {
                if (people.length === 1) first.technician = '';
                first.primaryChangeNotice = '請至少選擇一位' + designationLabel + '，再重新選擇預約時段。';
              }
              updatePeople();
              refreshSlots();
              const notice = peopleList.firstElementChild?.querySelector('[data-phone-primary-notice]');
              notice?.scrollIntoView({ block: 'center', behavior: 'instant' });
              notice?.focus({ preventScroll: true });
              return;
            }
            updatePeople();
            refreshSlots();
            addPerson.focus({ preventScroll: true });
          });
          row.appendChild(remove);
        }
        peopleList.appendChild(row);
      });
      addPerson.disabled = people.length >= maxPeople || !people.every(personComplete);
      if (focusIndex >= 0 && focusKey) {
        peopleList.children[focusIndex]?.querySelector('[data-phone-focus="' + focusKey + '"]')?.focus({ preventScroll: true });
      }
    }
    const technicianIsValid = person => Boolean(person.technician) &&
      (!singlePrimaryRequired(person) || designationIds.includes(person.technician)) && (isOnsite(person.technician)
      ? onsitePermitted(person) && (requiresFemale(person) ? settings.allowMemberOnsiteFemale === true : settings.allowMemberOnsiteGeneral === true)
      : availableStaff(person).some(tech => techId(tech) === person.technician));
    const personComplete = person => person.items.size && person.gender && technicianIsValid(person);
    const designationSatisfied = () => settings.requirePrimaryTechnician !== true ||
      people.some(person => designationIds.includes(person.technician));
    const validPeople = () => people.every(personComplete) && designationSatisfied();
    const serviceTarget = roster ? null : form.querySelector('[data-phone-service-target]');
    const missingFields = () => {
      if (!form.isConnected) return [];
      const missing = [];
      if (roster) {
        for (const [index, person] of people.entries()) {
          const row = peopleList.children[index];
          const label = '請選擇第 ' + (index + 1) + ' 位預約人的';
          const field = !person.gender ? 'gender' : !technicianIsValid(person) ? 'technician' : null;
          if (field) {
            const element = row?.querySelector('[data-phone-focus="' + field + '"]');
            if (element) missing.push({ element, message: label + (field === 'gender' ? '性別。' : '技師。') });
          } else if (!person.items.size && services.length) {
            const element = row?.querySelector('.service-picker-fieldset');
            if (element) missing.push({ element, message: label + '服務項目。' });
          }
        }
        if (modernDesignation && people.every(personComplete) && !designationSatisfied()) {
          const element = peopleList.firstElementChild?.querySelector('[data-phone-focus="technician"]');
          if (element) missing.push({ element, message: '請至少選擇一位' + designationLabel + '。' });
        }
      } else if (!selected.size && services.length) {
        missing.push({ element: serviceTarget, message: '請選擇服務項目。' });
      }
      if (!dateInput.validity.valid) missing.push({ element: dateInput.closest('label'), message: '請選擇可預約的日期。' });
      if (!selectedSlot && slotGrid.querySelector('button:not(:disabled)')) {
        missing.push({ element: slotHint, message: '請選擇預約時間。' });
      }
      return missing;
    };
    const quotePayload = () => roster ? {
      ...(member?{memberId:member.memberId}:{contactSalutation: salutationInput.value}),
      participants: people.map(person => ({ gender: person.gender,
        technicianId: isOnsite(person.technician) ? null : person.technician,
        items: [...person.items].map(([serviceId, quantity]) => ({ serviceId, quantity })) })),
    } : { items: selectedItems() };
    const colors = window.BookingServiceTypeColor;
    const category = service => String(service?.serviceType || '').trim() || '其他';
    const typeKey = service => colors?.normalize(category(service)) || category(service).toLowerCase();
    const colorType = (element, name) => {
      const slot = colors?.slot(name);
      if (!Number.isInteger(slot)) return;
      element.dataset.serviceTypeColor = String(slot);
      element.classList.add('booking-phone-type-' + slot);
    };
    let selectedSlot = null;
    let loadingSlots = false;
    let totalMinutes = null;
    let storeMinutes = null;
    let slotRequestSequence = 0;
    let observedDate = dateInput.value;
    let quotedDate = '';

    const selectedItems = () => [...selected.entries()].map(([serviceId, quantity]) => ({ serviceId, quantity }));
    const itemMinutes = () => Math.max(...(roster ? people.map(person => person.items) : [selected]).map(items =>
      [...items].reduce((sum, [serviceId, quantity]) => {
        const service = services.find(item => item.serviceId === serviceId);
        return sum + Number(service?.durationMinutes || 0) * quantity;
      }, 0)));

    const canSubmit = () => form.isConnected && (member?proxyCurrent():nativeCurrent()) && (roster ? validPeople() : selected.size > 0) && !!selectedSlot && !loadingSlots && Number.isInteger(totalMinutes)
      && quotedDate === dateInput.value && dateInput.validity.valid
      && totalMinutes > 0 && totalMinutes <= 1439 && !state.busy;
    const updateSubmit = () => { submit.disabled = !canSubmit(); };
    const showDuration = () => {
      const minutes = itemMinutes();
      const storeName = String(state.booking.settings?.storeServiceName || '店內服務');
      if (Number.isInteger(totalMinutes) && Number.isInteger(storeMinutes)) {
        durationLabel.textContent = '總服務時間：' + totalMinutes + ' 分鐘（' + (roster ? '最長一位的項目 ' : '項目 ') + minutes +
          ' 分鐘＋' + storeName + ' ' + storeMinutes + ' 分鐘，依系統計算）';
      } else {
        durationLabel.textContent = minutes > 0
          ? '項目服務 ' + minutes + ' 分鐘；正在確認' + storeName + '時間與總服務時間…'
          : '請先選擇預約項目。';
      }
    };
    const groups = new Map();
    const sorter = window.BookingServicePriceSort;
    const serviceTypeNames = (state.catalog.serviceTypes || []).map(type => type.name);
    services.forEach((service) => {
      const key = typeKey(service);
      if (!groups.has(key)) groups.set(key, { name: category(service), label: category(service), rows: [] });
      groups.get(key).rows.push(service);
    });
    function mountPhoneServicePicker(section, selected, person) {
      const servicePicker = section.querySelector('[data-phone-service-picker]');
      const serviceMessage = section.querySelector('[data-phone-service-message]');
      const duplicateActions = section.querySelector('[data-phone-duplicate-actions]');
      const selectedList = section.querySelector('[data-phone-selected-list]');
      const clearDuplicate = () => {
        duplicateActions.hidden = true;
        duplicateActions.replaceChildren();
        clearMessage(serviceMessage);
      };
      const hasCompanion = () => [...selected.keys()].some((serviceId) =>
        services.some((service) => service.serviceId === serviceId && service.requiresCompanionService !== true));
      const catalogGroups = [];
      const catalogButtons = new Map();
      const selectedGroups = new Map();
      const exhausted = services.length ? document.createElement('p') : null;
      if (exhausted) {
        exhausted.className = 'booking-phone-help';
        exhausted.textContent = '可選項目已全部加入目前選擇';
        exhausted.hidden = true;
      }
      const sectionForType = (name) => {
        const group = document.createElement('section');
        group.className = 'booking-phone-service-group service-type-group';
        group.setAttribute('aria-label', name + '服務');
        colorType(group, name);
        const heading = document.createElement('strong');
        group.appendChild(heading);
        return { group, heading, count: 0 };
      };
      const renderCatalog = () => {
        for (const group of catalogGroups) {
          let available = 0;
          for (const [service, row] of group.options) {
            row.hidden = selected.has(service.serviceId) || !serviceAllowedForPerson(person, service);
            if (!row.hidden) available++;
          }
          group.section.hidden = !available;
          const title = group.name + '（' + available + '）';
          group.heading.textContent = title;
          if (group.triggerTitle) group.triggerTitle.textContent = title;
        }
        if (exhausted) {
          const anyEligible = services.some(service => serviceAllowedForPerson(person, service));
          exhausted.textContent = anyEligible ? '可選項目已全部加入目前選擇' : '活動專屬技師目前沒有符合預約人條件的服務。';
          exhausted.hidden = catalogGroups.some(({ section }) => !section.hidden);
        }
      };
      const renderSelections = (focusServiceId) => {
        renderCatalog();
        let focusTarget;
        selectedList.replaceChildren();
        selectedGroups.clear();
        if (!selected.size) {
          const empty = document.createElement('p');
          empty.className = 'booking-phone-help';
          empty.textContent = '尚未選擇預約項目。';
          selectedList.appendChild(empty);
        }
        for (const [serviceId, quantity] of selected) {
          const service = services.find((item) => item.serviceId === serviceId);
          if (!service) continue;
          const row = document.createElement('div');
          row.className = 'booking-phone-selected-item selected-service-item';
          const summary = document.createElement('span');
          const title = document.createElement('strong');
          title.textContent = service.title;
          const details = document.createElement('small');
          details.textContent = (Number(service.durationMinutes || 0) * quantity) + ' 分鐘 · ' +
            formatMoney(Number(service.priceAmount || 0) * quantity);
          summary.append(title, details);
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'selected-service-remove';
          remove.textContent = '移除';
          remove.setAttribute('aria-label', '移除 ' + service.title);
          remove.addEventListener('click', () => {
            const next = new Map(selected);
            next.delete(serviceId);
            if (![...next.keys()].some((id) => services.some((item) => item.serviceId === id && !item.requiresCompanionService))
              && [...next.keys()].some((id) => services.some((item) => item.serviceId === id && item.requiresCompanionService))) {
              return showMessage(serviceMessage, '加購項目不能單獨保留，請先移除加購項目。', 'error');
            }
            selected.clear();
            for (const [id, count] of next) selected.set(id, count);
            clearDuplicate();
            clearMessage(message);
            const restoreFocus = document.activeElement === remove;
            updatePeople();
            renderSelections();
            if (restoreFocus) {
              const add = catalogButtons.get(serviceId);
              const trigger = add?.closest('.booking-service-category')?.querySelector('.service-category-trigger');
              const focus = trigger && window.matchMedia?.('(max-width: 768px)')?.matches &&
                trigger.getAttribute('aria-expanded') === 'false' ? trigger : add;
              focus?.focus({ preventScroll: true });
            }
            refreshSlots();
          });
          row.append(summary, remove);
          const key = typeKey(service);
          let selectedGroup = selectedGroups.get(key);
          if (!selectedGroup) {
            selectedGroup = { ...sectionForType(category(service)), label: category(service) };
            selectedGroups.set(key, selectedGroup);
          }
          selectedGroup.count++;
          selectedGroup.heading.textContent = category(service) + '（' + selectedGroup.count + '）';
          selectedGroup.group.appendChild(row);
          if (serviceId === focusServiceId) focusTarget = remove;
        }
        const selectedDisplay = Array.from(selectedGroups.values());
        for (const group of sorter?.sortGroupsByType(selectedDisplay, serviceTypeNames) || selectedDisplay) selectedList.appendChild(group.group);
        focusTarget?.focus({ preventScroll: true });
      };
      const catalogDisplay = Array.from(groups.values());
      for (const { name, rows } of sorter?.sortGroupsByType(catalogDisplay, serviceTypeNames) || catalogDisplay) {
        const { group: section, heading } = sectionForType(name);
        const options = [];
        catalogGroups.push({ section, heading, name, options });
        const optionList = document.createElement('div');
        section.classList.add('booking-service-category');
        section.dataset.serviceCategory = typeKey(rows[0]);
        optionList.className = 'service-picker booking-phone-category-options';
        section.appendChild(optionList);
        for (const service of sorter?.sortEntriesByPrice(rows) || rows) {
          const row = document.createElement('div');
          row.className = 'booking-phone-service-option service-choice';
          const description = document.createElement('span');
          const title = document.createElement('strong');
          title.textContent = service.title;
          const detail = document.createElement('small');
          detail.textContent = Number(service.durationMinutes || 0) + ' 分鐘 · ' +
            formatMoney(service.priceAmount) + (service.requiresCompanionService ? ' · 加購／需搭配一般項目' : '');
          description.append(title, detail);
          const add = document.createElement('button');
          add.className = 'service-add-button';
          add.type = 'button';
          add.textContent = '增加';
          add.setAttribute('aria-label', '增加 ' + service.title);
          const addSelected = (focusSelected) => {
            if (genderPending(person)) return;
            clearDuplicate();
            if (selected.has(service.serviceId) || !serviceAllowedForPerson(person, service)) return;
            if (service.requiresCompanionService && !hasCompanion()) {
              return showMessage(serviceMessage, '加購項目需要先選擇一般預約項目。', 'error');
            }
            selected.set(service.serviceId, 1);
            clearMessage(message);
            updatePeople();
            renderSelections(focusSelected ? service.serviceId : undefined);
            refreshSlots();
          };
          add.addEventListener('click', () => {
            if (genderPending(person)) return;
            clearDuplicate();
            if (service.requiresCompanionService && !hasCompanion()) {
              return showMessage(serviceMessage, '加購項目需要先選擇一般預約項目。', 'error');
            }
            if (!rows.some(item => selected.has(item.serviceId))) {
              return addSelected(document.activeElement === add);
            }
            showMessage(serviceMessage, '已選擇相同類型「' + name + '」的服務，仍要加入「' + service.title + '」嗎？', 'warning');
            const cancel = document.createElement('button');
            const confirm = document.createElement('button');
            cancel.type = confirm.type = 'button';
            cancel.className = 'button button-outline';
            confirm.className = 'button button-dark';
            cancel.textContent = '取消加入';
            confirm.textContent = '仍要加入';
            cancel.addEventListener('click', () => {
              clearDuplicate();
              add.focus({ preventScroll: true });
            });
            confirm.addEventListener('click', () => addSelected(true));
            duplicateActions.replaceChildren(cancel, confirm);
            duplicateActions.hidden = false;
            cancel.focus({ preventScroll: true });
          });
          row.append(description, add);
          optionList.appendChild(row);
          options.push([service, row]);
          catalogButtons.set(service.serviceId, add);
        }
        servicePicker.appendChild(section);
      }
      window.BookingServiceCategoryPicker?.enhance(servicePicker, null, { localState: true });
      for (const group of catalogGroups) {
        group.triggerTitle = group.section.querySelector('.service-category-trigger > span');
      }
      if (exhausted) servicePicker.appendChild(exhausted);
      if (!services.length) {
        const empty = document.createElement('p');
        empty.className = 'booking-phone-help';
        empty.textContent = '目前沒有開放的預約項目。';
        servicePicker.appendChild(empty);
      }
      return { section, render: renderSelections, renderCatalog };
    }
    const renderPhoneSlots = (slots, requestedDate) => {
      slotGrid.replaceChildren();
      const available = slots.filter((slot) => slot.available === true).length;
      const occupied = slots.filter((slot) => slot.unavailableReason === 'occupied').length;
      slotHint.textContent = slots.length
        ? '可選 ' + available + ' 個時段；已預約 ' + occupied + ' 個時段以灰色顯示，不可點選。'
        : '此日期沒有可容納完整服務時間的時段。';
      for (const slot of slots) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'booking-phone-slot';
        const nextDay = String(slot.startAt || '').slice(0, 10) !== requestedDate;
        const endNextDay = String(slot.endAt || '').slice(0, 10) !== requestedDate;
        button.textContent = (nextDay ? '隔日 ' : '') + String(slot.startTime || '') + '–' +
          String(slot.endTime || '') + (endNextDay ? '（隔日結束）' : '');
        button.disabled = slot.available !== true;
        button.setAttribute('aria-pressed', 'false');
        if (button.disabled) {
          button.title = slot.unavailableReason === 'occupied' ? '已預約，請先取消原預約' : '已過期或不可預約';
          button.setAttribute('aria-label', button.textContent + '，' + button.title + '，不可選擇');
          button.dataset.unavailableReason = String(slot.unavailableReason || 'unavailable');
        } else {
          button.setAttribute('aria-label', button.textContent + '，可選擇');
          let pointerStartedHere = false;
          button.addEventListener('pointerdown', (event) => { pointerStartedHere = event.button === 0; });
          button.addEventListener('pointercancel', () => { pointerStartedHere = false; });
          button.addEventListener('click', (event) => {
            // A native picker's trailing compatibility click must not pick a slot.
            // Keyboard and assistive activation use detail 0 and need no pointer.
            const unpairedPointerClick = event.detail > 0 && typeof window.PointerEvent === 'function' && !pointerStartedHere;
            pointerStartedHere = false;
            if (unpairedPointerClick || loadingSlots || !button.isConnected || requestedDate !== dateInput.value) return;
            selectedSlot = String(slot.startTime || '');
            phoneRequiredGuard?.refresh();
            slotGrid.querySelectorAll('.booking-phone-slot').forEach((item) => {
              const isCurrent = item === button;
              item.classList.toggle('selected', isCurrent);
              item.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
            });
            updateSubmit();
          });
        }
        slotGrid.appendChild(button);
      }
    };
    async function refreshSlots() {
      if(!form.isConnected||!nativeCurrent()||(member&&!proxyCurrent()))return;
      const seq = ++slotRequestSequence;
      const date = dateInput.value;
      observedDate = date;
      quotedDate = '';
      selectedSlot = null;
      totalMinutes = null;
      storeMinutes = null;
      slotGrid.replaceChildren();
      loadingSlots = Boolean((roster ? validPeople() : selected.size) && date && dateInput.validity.valid);
      phoneRequiredGuard?.refresh();
      slotHint.textContent = loadingSlots ? '正在取得可預約時段…' : roster
        ? (modernDesignation && people.every(personComplete) && !designationSatisfied()
          ? '請至少選擇一位' + designationLabel + '。'
          : '請逐位選好項目、性別及符合規則的技師或現場安排，再選日期。')
        : '請先選擇預約項目與日期。';
      showDuration();
      updateSubmit();
      if (!loadingSlots) return;
      try {
        const payload={ bookingDate:date,...quotePayload() };
        const result = member?await proxyRequest('slots',payload):await bookingRequest('admin.booking.phone.slots',payload);
        if(member&&!proxyCurrent())return;
        if (seq !== slotRequestSequence || !nativeCurrent() || !form.isConnected || els.bookingAdminCrudModal.classList.contains('hidden')) return;
        const total = Number(result.totalDurationMinutes);
        const store = Number(result.storeServiceMinutes);
        if (!Number.isInteger(total) || total < 1 || total > 1439 ||
            !Number.isInteger(store) || store < 0 || total !== itemMinutes() + store ||
            !Array.isArray(result.slots)) {
          throw clientError('INVALID_SLOT_RESPONSE', '無法確認服務時間，請重新整理後再試。');
        }
        totalMinutes = total;
        storeMinutes = store;
        quotedDate = date;
        renderPhoneSlots(result.slots, date);
      } catch (error) {
        if (seq !== slotRequestSequence || !nativeCurrent() || !form.isConnected || els.bookingAdminCrudModal.classList.contains('hidden')) return;
        if(member&&proxyAccessDenied(error))return closeModal(true);
        slotHint.textContent = error?.message || '無法取得可預約時段，請重新選擇日期。';
      } finally {
        if (seq === slotRequestSequence) {
          loadingSlots = false;
          showDuration();
          updateSubmit();
        }
      }
    }
    addPerson?.addEventListener('click', () => {
      if (addPerson.disabled) return;
      people.push(makePerson(''));
      updatePeople();
      peopleList.lastElementChild?.querySelector('[data-phone-focus="gender"]')?.focus({ preventScroll: true });
      refreshSlots();
    });
    if (roster) salutationInput.addEventListener('change', () => {
      const restoreFocus = document.activeElement === salutationInput;
      const first = people[0];
      first.gender = defaultGender();
      if (singlePrimaryRequired() && discardIncompatiblePrimaryServices(first)) {
        first.primaryChangeNotice = '已移除不符合的服務，請重新選擇。';
      }
      updatePeople();
      if (restoreFocus) salutationInput.focus({ preventScroll: true });
      refreshSlots();
    });
    const refreshForDateChange = () => {
      // Native date controls can emit both input and change for one value.
      if (dateInput.value !== observedDate) void refreshSlots();
    };
    dateInput.addEventListener('change', refreshForDateChange);
    dateInput.addEventListener('input', refreshForDateChange);
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!form.reportValidity() || !canSubmit()) {
        if (!canSubmit()) showMessage(message, '請先選好服務項目，並選取非灰色的可預約時段。', 'error');
        return;
      }
      const payload = {
        requestId: (member?'PROXY-':'PHONE-') + requestId,
        bookingDate: dateInput.value,
        startTime: selectedSlot,
        ...(member?{}:{contactSurname: form.querySelector('[data-phone-surname]').value.trim(),
          contactSalutation: form.querySelector('[data-phone-salutation]').value}),
        adminNote: form.querySelector('[data-phone-note]').value.trim(),
        ...quotePayload(),
      };
      await runModalAction(async () => {
        try {
          const result=member?await proxyRequest('create',payload):
            await bookingRequest('admin.booking.phone.create', window.BookingPricePublishing?.payload(state.config,payload,services) || payload, true);
          if(member&&(!proxyCurrent()||!form.isConnected))return false;
          if(member&&(!result?.bookingId||result.status!=='pending'))
            throw clientError('API_RESPONSE_UNCERTAIN','請先確認待審核清單，避免重複登記。');
          if(native){
            if(!nativeCurrent() || !form.isConnected) return false;
            if(typeof result?.bookingId!=='string'||!result.bookingId||result.status!==(member?'pending':'confirmed'))
              throw clientError('API_RESPONSE_UNCERTAIN','無法核對登記結果，請先查當日預約。');
            invalidateRootRead();
            window.dispatchEvent(new CustomEvent('member-admin:native-booking-day-invalidated'));
            state.rootEditSelectedDate=payload.bookingDate;
            const loaded=await loadRootEditDay(payload.bookingDate);
            if(!nativeCurrent() || !form.isConnected) return false;
            const visible=loaded && state.rootEditDay?.byId.has(result.bookingId);
            showMessage(els.bookingAdminQueueMessage,visible?(member?'已送出登記預約申請，等待確認。':'已完成登記預約。'):
              '已完成登記，但目前沒有讀回該筆。請查詢當日預約，不用重送。',visible?'success':'error');
          }
        } catch (error) {
          if(member&&form.isConnected&&proxyAccessDenied(error))closeModal(true);
          if (['PHONE_BOOKING_CONFLICT','BOOKING_SLOT_TAKEN','BOOKING_TECHNICIAN_UNAVAILABLE'].includes(error?.code)) refreshSlots();
          throw error;
        }
      });
    });
    const requestId = window.crypto.randomUUID();
    if (roster) {
      salutationInput.setAttribute('aria-label', '第 1 位預約人的性別與稱謂');
      salutationInput.dataset.phoneFocus = 'gender';
      updatePeople();
    } else mountPhoneServicePicker(form.querySelector('[data-phone-person-services]'), selected).render();
    if (showModal()) {
      const dialog = els.bookingAdminCrudModal;
      form.querySelector(member?'[data-reselect-member]':'[data-guest-select]')?.focus({preventScroll:true});
      phoneMissingFields = missingFields;
      phoneRequiredGuard ??= window.BookingRequiredScroll?.install(
        dialog.querySelector('.booking-admin-modal-card'),
        () => phoneMissingFields?.() || [],
        () => !!phoneMissingFields && !dialog.inert && !dialog.classList.contains('hidden'),
      );
    }
  }

  function renderBookingQueueSummary(booking, { allowCopy, historyPreview=false, group, tone=bookingQueueTone(booking) }) {
    const summary = document.createElement('summary');
    summary.className = 'booking-general-compact-summary';
    if (tone) {
      const label = document.createElement('span');
      label.className = 'booking-queue-tone-label';
      label.textContent = STATUS_LABELS[tone];
      summary.append(label);
    }
    const replacement = isFrontdeskReplacement(booking);
    const fields = [
      ['span', '日期', booking.bookingDate || '—'],
      ['span', '預約時間', String(booking.startTime || '—').slice(0, 5)],
      ['strong', '預約人', replacement ? '櫃檯人員預約' : (window.NativeAdminWorkbench && booking.memberDisplayName || bookingContactName(booking))],
    ];
    // Frontdesk replacements reserve capacity but have no customer contact.
    if (!replacement && !historyPreview) {
      const phone = String(booking.contactPhone || '');
      fields.push(['span', '電話', (window.BookingContactPhone?.format(phone) ?? phone) || '—']);
    }
    const summaryItems = Array.isArray(booking.participants) && booking.participants.length
      ? booking.participants.flatMap(person => person.items || [])
      : group?.participants?.length ? group.participants.flatMap(person => person.items || []) : bookingVisibleItems(booking);
    fields.push(['span', '預約項目', participantItemsLabel(summaryItems.filter(item => item.serviceId !== STORE_SERVICE_ID))]);
    for (const [tag, label, value] of fields) {
      const field = document.createElement(tag);
      field.textContent = `${label}：${value}`;
      summary.append(field);
    }
    if (allowCopy) {
      const quickCopy = createBookingCopyButton(booking);
      quickCopy.classList.add('booking-compact-copy-button');
      summary.append(quickCopy);
    }
    return summary;
  }

  function bookingQueueTone(booking) {
    if (booking.status === 'no_show') return 'no_show';
    if (booking.status !== 'pending') return '';
    // Day rows can carry cancellation state only on the matching queue revision.
    const review = booking.rootReview || booking;
    return review.cancellationRequestedAt && !review.cancellationReviewedAt ? '' : 'pending';
  }

  function linkedCancellationCopy(booking, query) {
    if (query.get('bookingId')!==String(booking.bookingId||'')) return false;
    const action=query.get('bookingAction');
    if (action==='copy-cancelled') return booking.status==='cancelled'&&
      booking.cancellationDecision==='approved'&&Boolean(booking.cancelledAt);
    return false;
  }

  function renderBookings() {
    if((nativeBenefitsCurrent&&!nativeBenefitsCurrent())||(nativeCorrectionCurrent&&!nativeCorrectionCurrent()))closeModal(true);
    const copyBusiness = window.NativeAdminWorkbench ? '' : state.config?.business || '';
    if (copyBusiness) window.BookingCopyText?.prepareFrontdesk?.(state.config,copyBusiness);
    const pending=state.booking.bookings || [];
    const nativeHistory=Boolean(window.NativeAdminWorkbench)&&ROOT_STATUS_FILTERS.has(state.filter);
    const historyRows=nativeHistory && state.rootStatusResult?.view===state.filter?state.rootStatusResult.bookings:null;
    const day=window.NativeAdminWorkbench && !nativeHistory && state.rootEditDay;
    const pendingById=new Map(day?pending.map(row=>[row.bookingId,row]):[]);
    const bookings=(nativeHistory ? historyRows||[] : day
      ? day.bookings.map(row=>{
          const review=pendingById.get(row.bookingId);
          return {...row,rootReview:row.status==='pending'&&review?.updatedAt===row.updatedAt?review:null};
        })
      : pending.filter((booking) => state.filter === 'all' || booking.status === state.filter)
    ).slice().sort(compareBookingSchedule);
    els.bookingAdminQueueEmpty.classList.toggle('hidden', bookings.length > 0 || (nativeHistory&&!historyRows));
    const existingCards = new Map(
      Array.from(els.bookingAdminQueue.querySelectorAll('[data-booking-id]'))
        .map((card) => [String(card.dataset.bookingId || ''), card])
        .filter(([bookingId]) => Boolean(bookingId))
    );
    const mayCancel = window.BusinessWorkspace?.canCancelBooking?.() === true;
    const nextSignatures = new Map();
    const retainedCards = new Set();

    bookings.forEach((booking) => {
      const bookingId = String(booking.bookingId || '');
      const storedGroup = (day ? day.groups : state.booking.groups)?.[bookingId];
      const hasStoredParticipants = Boolean(storedGroup && Array.isArray(storedGroup.participants) && storedGroup.participants.length);
      const group = groupForDisplay(storedGroup, booking);
      const renderSignature = JSON.stringify({ booking, group, hasStoredParticipants, copyBusiness, nativeHistory, pendingCancel:booking.status==='pending'&&mayCancel, rootRejectionReasons:state.booking.rootRejectionReasons, rootBenefits:window.NativeAdminWorkbench?nativeBookingBenefitsRights():null });
      nextSignatures.set(bookingId, renderSignature);
      const existingCard = existingCards.get(bookingId);
      if (existingCard && state.bookingRenderSignatures.get(bookingId) === renderSignature) {
        retainedCards.add(existingCard);
        els.bookingAdminQueue.appendChild(existingCard);
        return;
      }

      const card = document.createElement('details');
      card.className = 'booking-admin-booking booking-summary-normalized booking-general-collapsible';
      card.dataset.bookingId = bookingId;
      const tone = bookingQueueTone(booking);
      if (tone) card.dataset.bookingTone = tone;
      if (window.NativeAdminWorkbench) card.dataset.relayEventKind = booking.status==='cancelled'?'cancelled':'created';
      if (copyBusiness) card.dataset.bookingCopyBusiness = copyBusiness;
      const query = new URLSearchParams(window.location.search);
      const linked = query.get('bookingId') === bookingId;
      const cancellationCopy = linkedCancellationCopy(booking,query);
      const linkedCopy = linked && (query.get('bookingAction') === 'copy' || cancellationCopy);
      card.open = existingCard?.open ?? linked;
      card.append(renderBookingQueueSummary(booking, { allowCopy: !window.NativeAdminWorkbench, historyPreview:Boolean(window.NativeAdminWorkbench), group, tone }));
      if (window.NativeAdminWorkbench) {
        attachRootSummaryCopy(card,booking,day);
        card.dataset.bookingMemberName = booking.memberDisplayName || bookingContactName(booking);
        card.dataset.bookingDate = booking.bookingDate || '';
        card.dataset.bookingStartTime = String(booking.startTime || '').slice(0,5);
        card.dataset.bookingEndTime = String(booking.endTime || '').slice(0,5);
        if (nativeHistory) {
          attachRootStatusDetail(card,booking);
          appendBookingRecordStatus(card,booking,group,hasStoredParticipants);
          const view = state.rootStatusResult;
          const origin={
            current:()=>rootStatusVisible() && state.rootStatusResult===view && state.filter===view?.view,
            viewIsSelected:()=>rootStatusVisible() && state.filter===view?.view,
            refresh:()=>refreshRootStatus(),
            invalidate:()=>{ state.rootStatusResult=null; renderBookings(); },
            reloadHint:'結算已送出；請重新讀取目前分頁確認最新狀態。',
          };
          renderNativeBookingBenefitsAction(card,booking,origin);
          renderNativeNoShowAction(card,booking,origin);
          renderNoShowRestoreAction(card,booking,origin);
          if (canSettleNativeBooking(booking)) renderNativeCompletionAction(card,booking,origin);
          renderNativeDirectCancelAction(card,booking,origin);
        } else if(day){
          appendNote(card,booking.status==='confirmed'?'已確認':'待確認',false);
          if(hasStoredParticipants) card.append(renderParticipantDetails(booking,group,true));
          if(booking.rootReview) renderRootPendingDecision(card,booking.rootReview,true);
          const origin={
            current:()=>state.rootEditSelectedDate===day.date && state.rootEditDay?.date===day.date &&
              sameBookingVersion(state.rootEditDay.byId.get(booking.bookingId),booking),
            viewIsSelected:()=>state.rootEditSelectedDate===day.date && !ROOT_STATUS_FILTERS.has(state.filter),
            refresh:()=>loadRootEditDay(day.date),
            invalidate:()=>{ state.rootEditRead=null; state.rootEditDay=null; renderBookings(); },
            reloadHint:'結算已送出；請重新查詢當日預約確認最新狀態。',
          };
          renderNativeBookingBenefitsAction(card,booking,origin);
          renderNativeNoShowAction(card,booking,origin);
          if (canSettleNativeBooking(booking)) renderNativeCompletionAction(card,booking,origin);
          renderNativeDirectCancelAction(card,booking,origin);
        } else {
          const participants = Array.isArray(booking.participants) && booking.participants.length
            ? booking.participants
            : group.participants.map(person => ({...person, technicianName:booking.technicianName}));
          const pendingGroup = {...group, participants};
          card.append(renderBookingSummary(booking, pendingGroup, hasStoredParticipants, {pendingPreview:true}));
          appendBookingRecordStatus(card,booking,pendingGroup,false);
          const decisions = renderRootPendingDecision(card,booking);
          const viewIsSelected=()=>state.filter==='pending' && !state.rootEditDay && !state.rootEditRead;
          const origin={
            current:()=>viewIsSelected() && state.booking.bookings.some(row=>sameBookingVersion(row,booking)),viewIsSelected,
            refresh:()=>refreshRootQueue(),invalidate:()=>{
              invalidateRootRead();
              state.booking.bookings=state.booking.bookings.filter(row=>row.bookingId!==booking.bookingId);
              renderBookings();renderStats();
            },
          };
          renderNativeBookingBenefitsAction(card,booking,origin,true);
          renderNativeNoShowAction(card,booking,origin,true);
          renderNativeDirectCancelAction(card,booking,origin,true);
          if (decisions) {
            const actions = decisions[0].parentElement;
            actions.append(...decisions);
          }
        }

        if (existingCard) existingCard.remove();
        retainedCards.add(card);
        els.bookingAdminQueue.append(card);
        return;
      }
      if (linked) {
        card.classList.add('booking-detail-target');
        const hint = document.createElement('p');
        hint.textContent = linkedCopy
          ? '已載入這筆預約。請按「複製預約內容」將完整資料複製到剪貼簿。'
          : '已載入 LINE 通知對應預約，請核對最新狀態後操作。';
        card.append(hint);
      }
      card.dataset.bookingMemberCode = String(booking.memberCode || '');
      card.dataset.bookingMemberName = String(booking.memberDisplayName || '');
      card.dataset.bookingDate = String(booking.bookingDate || '');
      card.dataset.bookingStartTime = String(booking.startTime || '').slice(0, 5);
      card.dataset.bookingEndTime = String(booking.endTime || '').slice(0, 5);
      card.dataset.bookingStartAt = String(booking.startAt || '');
      card.dataset.bookingEndAt = String(booking.endAt || '');
      card.dataset.bookingCopyItems = JSON.stringify(bookingVisibleItems(booking).map((item) => ({
        serviceTitle: String(item?.serviceTitle || '預約項目').trim(),
        quantity: Math.max(1, Number(item?.quantity || 1)),
      })));
      card.dataset.bookingCopyGroup = JSON.stringify({
        partySize: Math.max(1, Number(group?.partySize || group?.participants?.length || 1)),
        participants: (group?.participants || []).map((participant) => ({
          gender: participant?.gender,
          technicianName: String(participant?.technicianName || '現場安排'),
          memberNote: String(participant?.memberNote || ''),
          items: Array.isArray(participant?.items) ? participant.items.map((item) => ({
            serviceTitle: String(item?.serviceTitle || '預約項目').trim(),
            quantity: Math.max(1, Number(item?.quantity || 1)),
          })) : [],
        })),
      });
      card.dataset.bookingCopyContactName = isFrontdeskReplacement(booking) ? '櫃檯人員預約' : bookingContactName(booking);
      card.dataset.bookingCopyContactSalutation = globalThis.BookingCopyText?.bookingPersonSalutation?.(booking) || '';
      card.dataset.bookingCopyFirstParticipantGender = String(booking.firstParticipantGender || '');
      card.dataset.bookingCopyPhone = isFrontdeskReplacement(booking) ? '' : String(booking.contactPhone || '—');
      card.dataset.bookingFrontdeskReplacement = String(isFrontdeskReplacement(booking));
      card.dataset.bookingCopyMemberNote = String(booking.memberNote || '');
      card.dataset.bookingCopyAdminNote = String(booking.adminNote || '');
      if(cancellationCopy)card.dataset.bookingCopyCancellation='true';

      card.appendChild(renderBookingSummary(booking, group, hasStoredParticipants));

      appendBookingRecordStatus(card,booking,group,hasStoredParticipants);
      renderNoShowRestoreAction(card,booking);

      if (booking.status === 'completed' && !isPhoneBooking(booking)) {
        card.appendChild(actionButton('更正已完成訂單', 'button button-outline', () => openCompletedBookingModal(booking, group)));
      }
      if (canEditBooking(booking)) {
        const note = document.createElement('label');
        note.className = 'booking-admin-note-field';
        note.textContent = '管理端說明（選填）';
        const textarea = document.createElement('textarea');
        textarea.maxLength = 500;
        textarea.rows = 2;
        textarea.value = booking.adminNote || '';
        note.appendChild(textarea);
        card.appendChild(note);

        const actions = document.createElement('div');
        actions.className = 'booking-admin-actions';
        if (!isPhoneBooking(booking)) {
          if (!hasStoredParticipants) {
            actions.append(actionButton('修改服務項目', 'button button-outline', () => openBookingItemsModal(booking)));
          }
          const benefitsAction=actionButton('修改預約票券', 'button button-outline', () => openBookingBenefitsModal(booking));
          benefitsAction.dataset.bookingBenefitsAction='true';
          actions.append(benefitsAction);
        }
        if (booking.status === 'pending' || booking.status === 'confirmed') {
          const reason = noShowUnavailableReason(booking, state.booking.noShowRisk?.policy);
          const visibleReason = noShowDisplayReason(reason);
          const noShow = actionButton('爽約', 'button button-danger', () => openNoShow(booking, textarea.value));
          noShow.dataset.noShowId=bookingId; noShow.disabled = Boolean(reason); noShow.title = visibleReason;
          noShow.setAttribute('aria-label', visibleReason ? `爽約：${visibleReason}` : '爽約');
          if (!isPhoneBooking(booking)) {
            actions.append(noShow);
          }
        }
        if (booking.status === 'pending') {
          const start = pendingCancelStart(booking);
          if (Number.isFinite(start)) {
            const generation = window.BusinessContext?.generation;
            const cancel = actionButton('取消預約', 'button button-danger', () => {
              if (!card.isConnected || !card.open || generation !== window.BusinessContext?.generation ||
                  !(pendingCancelStart(booking) <= Date.now())) return;
              return updateBookingStatus(booking, 'cancelled', textarea.value);
            });
            cancel.dataset.pendingCancelAt = String(start);
            actions.append(cancel);
          }
          actions.append(
            actionButton('不通過', 'button button-outline', () => openRejectionModal(booking, textarea.value)),
            actionButton('確認預約', 'button button-dark', () => updateBookingStatus(booking, 'confirmed', textarea.value)),
          );
        } else if (isPhoneBooking(booking)) {
          actions.append(actionButton('取消登記預約', 'button button-danger', () =>
            updateBookingStatus(booking, 'cancelled', textarea.value)));
        } else {
          actions.append(
            actionButton('確認服務完成', 'button button-dark', () => updateBookingStatus(booking, 'completed', textarea.value)),
            actionButton('取消預約', 'button button-danger', () => updateBookingStatus(booking, 'cancelled', textarea.value)),
          );
        }
        card.appendChild(actions);
      }

      if (existingCard) existingCard.remove();
      retainedCards.add(card);
      els.bookingAdminQueue.appendChild(card);
    });

    Array.from(els.bookingAdminQueue.children).forEach((card) => {
      if (!retainedCards.has(card)) card.remove();
    });
    state.bookingRenderSignatures = nextSignatures;
    scheduleNoShowReviewBoundary();
    window.NativeBookingRelayRooms?.refresh();
    if((nativeBenefitsCurrent&&!nativeBenefitsCurrent())||(nativeCorrectionCurrent&&!nativeCorrectionCurrent()))closeModal(true);
  }


  function nativeCopyFromDetail(booking,result){
    if(result?.bookingId!==booking.bookingId||result.updatedAt!==booking.updatedAt||
        typeof result.frontdeskReplacement!=='boolean'||!Array.isArray(result.group?.participants)||
        (booking.frontdeskReplacement===true&&result.frontdeskReplacement!==true)||
        (result.frontdeskReplacement===true?result.contact!==null:result.contact?.bookingId!==booking.bookingId))
      throw clientError('API_RESPONSE_ERROR','預約明細不完整，請重新讀取。');
    const omitContact=result.frontdeskReplacement===true;
    const selected={...booking,...result.contact,...(omitContact?{bookingSource:'phone',frontdeskReplacement:true}:{})};
    const participants=result.group.participants.length?result.group.participants:
      result.partySize===1&&result.group.partySize===0&&result.legacyCopyParticipants?.length===1?result.legacyCopyParticipants:[];
    return {
      bookingDate:selected.bookingDate,startTime:selected.startTime,endTime:selected.endTime,
      startAt:selected.startAt,endAt:selected.endAt,name:bookingContactName(selected),phone:selected.contactPhone,
      firstParticipantGender:selected.firstParticipantGender,partySize:result.partySize,
      participants:Array.isArray(participants)?participants.map((person,index)=>({
        ...person,memberNote:person.memberNote||(index===0?selected.memberNote:''),
      })):[],adminNote:selected.adminNote,omitContact,cancelled:selected.status==='cancelled',
    };
  }

  function attachRootSummaryCopy(card,booking,day){
    if(!booking.bookingId||typeof booking.updatedAt!=='string'||!Number.isFinite(Date.parse(booking.updatedAt)))return;
    const scope=window.BusinessContext?.generation,generation=state.rootQueueGeneration;
    const filter=state.filter;
    const current=()=>card.isConnected&&scope===window.BusinessContext?.generation&&
      generation===state.rootQueueGeneration&&rootBookingQueueVisible()&&state.queueMode==='standard'&&
      filter===state.filter&&(day?state.rootEditDay?.date===day.date&&state.rootEditSelectedDate===day.date:
        ROOT_STATUS_FILTERS.has(filter)?rootStatusVisible():!state.rootEditDay&&!state.rootEditRead);
    const button=createBookingCopyButton(booking);
    button.classList.add('booking-compact-copy-button');
    button.setAttribute('aria-label','複製預約內容');
    const bound=window.BookingCopyFormat?.bindWorkbenchRead(button,async()=>{
      if(!current())throw clientError('BOOKING_NOT_READY','請重新開啟這筆預約。');
      try {
        const result=await window.NativeAdminWorkbench.request('admin.booking.record.detail',
          {bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt});
        if(!current())throw clientError('BOOKING_NOT_READY','請重新開啟這筆預約。');
        return nativeCopyFromDetail(booking,result);
      }catch(error){
        if(current())rootQueueDenied(error);
        throw error;
      }
    },current);
    if(bound)card.querySelector('summary').append(button);
  }

  function attachRootStatusDetail(card,booking) {
    const box=document.createElement('div');
    box.append(renderBookingSummary(booking,groupForDisplay(null,booking),false,{historyPreview:true}));
    card.append(box);
    if (!booking.updatedAt) return;
    const base=box.firstElementChild;
    const view=state.rootStatusResult;
    const native=window.NativeAdminWorkbench;
    let revision=0;
    let openRead=false;
    const status=document.createElement('p');
    status.className='form-message';
    status.setAttribute('role','status');
    const retry=actionButton('重新讀取預約明細','button button-outline',load);
    async function load() {
      if (openRead || !card.open || !rootStatusVisible() || state.rootStatusResult!==view || !card.isConnected) return;
      openRead=true;
      const sequence=++revision;
      const scope=window.BusinessContext?.generation;
      const current=()=>sequence===revision && scope===window.BusinessContext?.generation &&
        state.rootStatusResult===view && card.isConnected && card.open && rootStatusVisible();
      status.textContent='正在讀取聯絡資料與逐位預約明細…';
      box.replaceChildren(base,status);
      try {
        const result=await native.request('admin.booking.record.detail',{
          bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,
        });
        if (!current()) return;
        if (result?.bookingId!==booking.bookingId || result.updatedAt!==booking.updatedAt ||
          !Array.isArray(result.group?.participants) || result.group.partySize!==result.group.participants.length ||
          (booking.frontdeskReplacement===true && result.frontdeskReplacement!==true) ||
          (result.frontdeskReplacement===true ? result.contact!==null : result.contact?.bookingId!==booking.bookingId))
          throw clientError('API_RESPONSE_ERROR','預約明細不完整，請重新讀取。');
        const selected={...booking,...result.contact,...(result.frontdeskReplacement===true?{bookingSource:'phone',frontdeskReplacement:true}:{})};
        const hasParticipants=result.group.participants.length>0;
        const detail=renderBookingSummary(selected,groupForDisplay(result.group,booking),hasParticipants,{
          historyPreview:true,verifiedDetail:true,
        });
        const copy=createBookingCopyButton(selected);
        if (window.BookingCopyFormat?.bindWorkbenchRecord(copy,nativeCopyFromDetail(booking,result),current)) detail.appendChild(copy);
        if(selected.status==='completed'&&selected.bookingSource==='member'&&!selected.frontdeskReplacement&&hasParticipants&&
            result.partySize===result.group.participants.length&&new Set(result.group.participants.map(person=>person.position)).size===result.partySize&&
            result.group.participants.every(person=>Number.isInteger(person.position)&&person.position>=1&&
              person.position<=result.partySize&&Array.isArray(person.items))){
          const selectedView=()=>scope===window.BusinessContext?.generation&&rootStatusVisible()&&state.filter===view?.view;
          detail.append(actionButton('更正已完成訂單','button button-outline',()=>{
            if(!state.busy&&current()&&els.bookingAdminCrudModal.classList.contains('hidden'))
              openCompletedBookingModal(selected,result.group,{current,selected:selectedView,refresh:()=>refreshRootStatus(),
                invalidate:()=>{state.rootStatusResult=null;renderBookings();}});
          }));
        }
        box.replaceChildren(detail);

      } catch(error) {
        if (!current()) return;
        if ([401,403].includes(error?.status)) {
          rootQueueDenied(error);
          return;
        }
        status.textContent=error?.message||'暫時無法取得預約明細，請重新讀取。';
        box.replaceChildren(base,status,retry);
      } finally {
        if (sequence===revision) openRead=false;
      }
    }
    card.addEventListener('toggle',()=>{
      if (card.open) {
        if(box.firstElementChild===base) void load();
      } else {
        revision++;
        openRead=false;
        box.replaceChildren(base);
        if(nativeCorrectionCurrent&&!nativeCorrectionCurrent())closeModal(true);
      }
    });
  }

  function appendBookingRecordStatus(card,booking,group,hasStoredParticipants) {
    const heading = document.createElement('div');
    heading.className = 'booking-admin-booking-heading';
    if (isPhoneBooking(booking) && !isFrontdeskReplacement(booking)) {
      const source = document.createElement('span');
      source.className = 'booking-admin-status';
      source.textContent = group.participants.some(person => Boolean(person.technicianId))
        ? '管理端登記 · 已指定技師' : '管理端登記 · 現場安排';
      heading.appendChild(source);
    }
    const status = document.createElement('span');
    status.className = `booking-admin-status status-${booking.status}`;
    status.textContent = STATUS_LABELS[booking.status] || booking.status;
    heading.appendChild(status);
    card.appendChild(heading);

    const benefitCards = renderBookingBenefitCards(booking.benefits);
    if (benefitCards) card.appendChild(benefitCards);
    if (booking.memberNote && !hasStoredParticipants) appendNote(card, `會員備註：${booking.memberNote}`, false);
    if (booking.adminNote) appendNote(card, `管理端說明：${booking.adminNote}`, true);
    if (booking.rejectionReason) appendNote(card, '拒絕原因：' + (booking.rejectionReasonLabel || ({technician_leave:'預約中有休假技師',unrecorded_phone_booking:'該時段已被現場人員預約但未登記'}[booking.rejectionReason] || booking.rejectionReason)), true);
    const cancellationPending = Boolean(booking.cancellationRequestedAt && !booking.cancellationReviewedAt);
    if (cancellationPending) appendNote(card, '預約資料尚未更新，請重新讀取後再操作。', true);
  }

  function renderRootPendingDecision(card, booking, standalone=false) {
    if (booking.cancellationRequestedAt && !booking.cancellationReviewedAt) {
      if (standalone) appendNote(card, '預約資料尚未更新，請重新讀取後再操作。', true);
      return;
    }
    const note = document.createElement('label');
    note.className = 'booking-admin-note-field';
    note.textContent = '管理端說明（選填）';
    const textarea = document.createElement('textarea');
    textarea.maxLength = 500;
    textarea.rows = 2;
    textarea.value = booking.adminNote || '';
    note.append(textarea);
    const button = actionButton('確認預約','button button-dark',() => writeRootPendingDecision(booking, textarea.value, button));
    const actions = document.createElement('div');
    actions.className = 'booking-admin-actions';

    const reasons = Array.isArray(state.booking.rootRejectionReasons) ? state.booking.rootRejectionReasons : [];
    if (booking.rejectionEligible === true && reasons.length) {
      const reject = actionButton('拒絕預約','button button-danger',() => {
        if (state.busy || !rootBookingQueueVisible()) return;
        const controls = document.createElement('div');
        controls.className = 'booking-admin-settings-block';
        const field = document.createElement('label');
        field.className = 'booking-admin-note-field';
        field.textContent = '拒絕原因';
        const select = document.createElement('select');
        select.append(new Option('請選擇拒絕原因',''));
        for (const reason of reasons) select.append(new Option(reason.label,reason.id));
        field.append(select);
        const submit = actionButton('送出拒絕','button button-danger',() => {
          const reason = reasons.find(row => row.id === select.value);
          if (!reason || state.busy || !rootBookingQueueVisible()) return;
          const name = booking.memberDisplayName || bookingContactName(booking) || '此預約人';
          const time = String(booking.startTime || '—').slice(0,5)+'–'+String(booking.endTime || '—').slice(0,5);
          if (!window.confirm('確定拒絕 '+name+' 的預約？\n'+booking.bookingDate+' '+time+'\n原因：'+reason.label)) return;
          void writeRootPendingDecision(booking, textarea.value, submit, reason.id);
        });
        submit.disabled = true;
        select.addEventListener('change',() => { submit.disabled = !select.value; });
        const cancel = actionButton('取消拒絕','button button-outline',() => {
          if (state.busy) return;
          controls.remove();
          reject.hidden = false;
          reject.focus();
        });
        reject.hidden = true;
        controls.append(field,submit,cancel);
        card.append(controls);
        select.focus();
      });
      actions.append(reject);
    }
    actions.append(button);
    card.append(note, actions);
    return Array.from(actions.children);
  }

  async function writeRootPendingDecision(booking, adminNote, button, rejectionReason) {
    if (state.busy || !rootBookingQueueVisible()) return;
    const status = rejectionReason ? 'rejected' : 'confirmed';
    const decision = rejectionReason ? '拒絕' : '確認';
    const scope = window.BusinessContext?.generation;
    const generation = state.rootQueueGeneration;
    const isCurrent = () => generation === state.rootQueueGeneration &&
      scope === window.BusinessContext?.generation && rootBookingQueueVisible() &&
      Boolean(window.NativeAdminWorkbench?.getSession());
    state.busy = true;
    button.disabled = true;
    clearMessage(els.bookingAdminQueueMessage);
    const finishPending = window.AdminBookingUX?.begin?.();
    try {
      const result = await window.NativeAdminWorkbench.request('admin.booking.status.update',{
        bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,status,adminNote,
        ...(rejectionReason ? {rejectionReason} : {}),
      });
      if (!isCurrent()) return;
      if (result?.booking?.bookingId!==booking.bookingId || result.booking.status!==status) {
        throw clientError('API_RESPONSE_UNCERTAIN','無法核對預約處理結果，請先更新預約清單。');
      }
      // Ignore any queue snapshot started before this decision committed.
      invalidateRootRead();
      window.dispatchEvent(new CustomEvent('member-admin:native-booking-day-invalidated'));
      state.booking.bookings = state.booking.bookings.filter(row => row.bookingId!==booking.bookingId);
      renderBookings();
      renderStats();
      showMessage(els.bookingAdminQueueMessage,'已'+decision+'預約。','success');
      window.dispatchEvent(new Event('native-admin:booking-committed'));
      await Promise.all([refreshRootQueue(),state.rootEditDay&&loadRootEditDay(state.rootEditDay.date)]);
      if(isCurrent()) showMessage(els.bookingAdminQueueMessage,'已'+decision+'預約。','success');
    } catch (error) {
      if (!isCurrent()) return;
      const needsRefresh = ['API_RESPONSE_UNCERTAIN','BOOKING_CONFLICT','BOOKING_CANCELLATION_PENDING','BOOKING_NOT_FOUND','BOOKING_REJECTION_REASON_REQUIRED','BOOKING_MODIFICATION_REVIEW_REQUIRED'].includes(error?.code);
      if (rootQueueDenied(error)) return;
      showMessage(els.bookingAdminQueueMessage,error?.message || '目前無法'+decision+'預約。','error');
      if (needsRefresh) {
        invalidateRootRead();
        window.dispatchEvent(new CustomEvent('member-admin:native-booking-day-invalidated'));
        await refreshRootQueue();
      }
    } finally {
      state.busy = false;
      if (isCurrent() && button.isConnected) button.disabled = false;
      finishPending?.();
    }
  }

  function isPhoneBooking(booking) {
    return Boolean(booking && booking.bookingSource === 'phone');
  }

  function isFrontdeskReplacement(booking) {
    return isPhoneBooking(booking) && booking.frontdeskReplacement === true;
  }

  function canEditBooking(booking) {
    return Boolean(
      (booking?.status === 'pending' || booking?.status === 'confirmed')
      && !(booking?.cancellationRequestedAt && !booking?.cancellationReviewedAt)
    );
  }

  function groupForDisplay(group, booking) {
    if (group && Array.isArray(group.participants) && group.participants.length) return group;
    const items = bookingVisibleItems(booking);
    if (!items.length) return { partySize: 1, participants: [] };
    return {
      partySize: 1,
      participants: [{
        position: 1,
        technicianId: '',
        technicianName: '現場安排',
        isPrimaryTechnician: false,
        items,
      }],
      totalDurationMinutes: Number(booking?.totalDurationMinutes || 0),
      totalAmount: Number(booking?.totalAmount || 0),
    };
  }

  // This describes the member's preference, not the delivery state of a LINE message.
  function bookingReminderSummary(booking) {
    if (booking?.reminderEnabled !== true) {
      return booking?.reminderEnabled === false ? '未設定' : '資料未同步';
    }
    const hours = Number(booking.reminderLeadHours);
    if (Number.isInteger(hours) && hours >= 1 && hours <= 24) return `已設定｜預約前 ${hours} 小時`;
    const time = String(booking.reminderTime || '').slice(0, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return '已設定｜提醒時間未取得';
    return `已設定｜預約前一天 ${time}（台灣時間）`;
  }

  function renderBookingSummary(booking, group, hasStoredParticipants, {historyPreview=false,verifiedDetail=false,pendingPreview=false}={}) {
    const summary = document.createElement('div');
    summary.className = 'booking-received-summary';

    const memberMeta = document.createElement('div');
    memberMeta.className = 'booking-member-meta';
    // Show the canonical identifier used by booking APIs, not the idempotency request_id.
    const bookingId = String(booking.bookingId || '').trim();
    const idMeta = summaryMetaItem('預約編號', bookingId || '—');
    idMeta.className += ' booking-id-meta';
    if (bookingId) {
      const copyIdButton = document.createElement('button');
      copyIdButton.type = 'button';
      copyIdButton.className = 'booking-id-copy-button';
      copyIdButton.textContent = '複製編號';
      copyIdButton.setAttribute('aria-label', `複製預約編號 ${bookingId}`);
      idMeta.appendChild(copyIdButton);
    }
    memberMeta.appendChild(idMeta);
    if (pendingPreview) {
      const partySize = Number(booking.partySize || group?.participants?.length || 1);
      memberMeta.append(summaryMetaItem('預約人數', `${Math.max(1, partySize)} 位`));
      if (booking.memberDisplayName) memberMeta.append(summaryMetaItem('LINE 名稱', booking.memberDisplayName));
    } else {
      if (isPhoneBooking(booking)) {
        memberMeta.append(summaryMetaItem('預約來源', isFrontdeskReplacement(booking) ? '櫃檯人員預約' : '管理端登記 · 非會員'));
      } else {
        memberMeta.append(
          summaryMetaItem('LINE 名稱', String(booking.memberDisplayName || '未取得')),
          summaryMetaItem('會員編號', String(booking.memberCode || '未取得')),
          summaryMetaItem('LINE 預約提醒', bookingReminderSummary(booking)),
        );
      }
      const bookingTotalMinutes = isPhoneBooking(booking) ? booking.totalDurationMinutes : (group?.totalDurationMinutes ?? booking.totalDurationMinutes);
      memberMeta.append(
        summaryMetaItem('總服務時間', `${Math.max(0, Number(bookingTotalMinutes || 0))} 分鐘`),
        summaryMetaItem('總金額', formatMoney(Number(group?.totalAmount ?? booking.totalAmount ?? 0))),
      );
    }
    if(group?.serviceRecipientMemberCode)memberMeta.append(summaryMetaItem('實際受服務者',`${group.serviceRecipientName||'好友'} · ${group.serviceRecipientMemberCode}（好友代約）`));
    summary.appendChild(memberMeta);

    const dateTime = document.createElement('p');
    dateTime.className = 'booking-received-datetime';
    dateTime.textContent = `${formatBookingDateSummary(booking.bookingDate)} 營業班次 · ${String(booking.startTime || '—').slice(0, 5)}–${String(booking.endTime || '—').slice(0, 5)}${String(booking.endAt || '').slice(0, 10) > String(booking.startAt || '').slice(0, 10) ? '（隔日）' : ''}`;
    summary.appendChild(dateTime);

    if (pendingPreview) {
      // The queue projection is enough for the layout, not for private contact or pricing.
      summary.append(renderParticipantDetails(booking,group,hasStoredParticipants,{readOnly:true}));
    } else if (historyPreview && !verifiedDetail) {
      summary.append(summaryMetaItem('預約項目',participantItemsLabel(bookingVisibleItems(booking)) || '—'));
    } else {
      // A staff-created occupied slot has no customer contact details.
      if (!isFrontdeskReplacement(booking)) {
        const contactName = document.createElement('p');
        contactName.className = 'booking-received-name';
        contactName.textContent = bookingContactName(booking);
        summary.appendChild(contactName);

        const phone = document.createElement('p');
        phone.className = 'booking-received-phone';
        phone.textContent = `電話：${(window.BookingContactPhone?.format(booking.contactPhone) ?? booking.contactPhone) || '—'}`;
        summary.appendChild(phone);

        const gender = document.createElement('p');
        gender.className = 'booking-received-contact-gender';
        gender.dataset.recordedContactSalutation = globalThis.BookingCopyText?.bookingPersonSalutation?.(booking) || '';
        gender.dataset.firstParticipantGender = String(booking.firstParticipantGender || '');
        gender.textContent = `預約人性別：${globalThis.BookingCopyText?.contactGenderLabel(gender.dataset.recordedContactSalutation) || '未填'}`;
        summary.appendChild(gender);
      }

      if (verifiedDetail && !hasStoredParticipants) {
        summary.append(summaryMetaItem('預約項目',participantItemsLabel(bookingVisibleItems(booking)) || '—'));
      } else summary.appendChild(renderParticipantDetails(booking, group, hasStoredParticipants,{readOnly:historyPreview}));
      if (!historyPreview) summary.appendChild(createBookingCopyButton(booking));
    }
    return summary;
  }

  function createBookingCopyButton(booking) {
    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'booking-copy-button';
    copyButton.dataset.bookingAdminAction = 'copy-booking';
    copyButton.textContent = '複製預約內容';
    copyButton.setAttribute('aria-label', `複製 ${isFrontdeskReplacement(booking) ? '櫃檯人員預約' : bookingContactName(booking)} 的預約內容`);
    return copyButton;
  }

  function summaryMetaItem(label, value) {
    const item = document.createElement('div');
    item.className = 'booking-member-meta-item';
    const key = document.createElement('span');
    key.className = 'booking-member-meta-label';
    key.textContent = label;
    const content = document.createElement('strong');
    content.textContent = value;
    item.append(key, content);
    return item;
  }

  function renderParticipantDetails(booking, group, hasStoredParticipants,{readOnly=false}={}) {
    const box = document.createElement('section');
    box.className = 'booking-group-admin-details';
    box.setAttribute('aria-label', '逐位預約明細');
    const participants = Array.isArray(group?.participants) ? group.participants : [];

    if (!participants.length) {
      const empty = document.createElement('p');
      empty.textContent = '逐位預約明細尚未建立。';
      box.appendChild(empty);
      return box;
    }

    if (!readOnly && window.NativeAdminWorkbench && participants.length > 1 && canEditParticipant(booking,'technician') && !isPhoneBooking(booking)) {
      box.appendChild(actionButton('同時修改多人技師','button button-outline',() => openParticipantTechnicianEditor(booking,group,null)));
    }

    participants.forEach((participant, index) => {
      const block = document.createElement('div');
      block.className = 'booking-group-admin-participant';

      const heading = document.createElement('strong');
      heading.textContent = participantLabel(index)+(participant.friendName ? ' · ' + participant.friendName : '');
      const items = document.createElement('p');
      items.textContent = `預約項目：${participantItemsLabel(participant.items)}`;
      const tech = document.createElement('p');
      const techName = String(participant.technicianName || '現場安排').replace(/（(?:主要|活動專屬)技師）/g, '').trim() || '現場安排';
      tech.textContent = `預約技師：${techName}`;
      const gender = document.createElement('p');
      gender.className = 'booking-participant-gender';
      gender.dataset.gender = globalThis.BookingCopyText?.participantGender?.(participant,index,booking.firstParticipantGender) || '';
      gender.textContent = `性別：${globalThis.BookingCopyText?.genderLabel(gender.dataset.gender) || '未填'}`;
      block.append(heading, gender, items, tech);
      if (participant.memberNote) {
        const note = document.createElement('p');
        note.textContent = `個別備註：${participant.memberNote}`;
        block.appendChild(note);
      }

      if (!readOnly && hasStoredParticipants && canEditBooking(booking) && !isPhoneBooking(booking)) {
        const actions = document.createElement('div');
        actions.className = 'booking-admin-actions';
        actions.style.margin = '4px 0 0';
        if(canEditParticipant(booking,'items')) actions.append(
          actionButton('修改此位項目', 'button button-outline', () => openParticipantItemsEditor(booking, group, index)));
        if(canEditParticipant(booking,'technician')) actions.append(
          actionButton('修改此位技師', 'button button-outline', () => openParticipantTechnicianEditor(booking, group, index)));
        if(actions.childElementCount) block.appendChild(actions);
      }

      box.appendChild(block);
    });

    return box;
  }

  function canEditParticipant(booking,kind) {
    if(!canEditBooking(booking)) return false;
    if(!window.NativeAdminWorkbench) return true;
    const day=state.rootEditDay;
    const live=day?.byId.get(booking.bookingId);
    return rootBookingQueueVisible() && Boolean(window.NativeAdminWorkbench.getSession()) &&
      live?.updatedAt===booking.updatedAt && live?.editCapabilities?.[kind]===true;
  }

  async function submitParticipantEdit(booking,kind,participants,ordinaryWrite) {
    const native=window.NativeAdminWorkbench;
    if(!native) return runModalAction(ordinaryWrite);
    const day=state.rootEditDay;
    if(state.busy || !canEditParticipant(booking,kind)) return;
    state.busy=true;
    const message=els.bookingAdminCrudModalBody.querySelector('[data-modal-message]');
    const relevant=()=>rootBookingQueueVisible() && state.rootEditDay===day && Boolean(native.getSession());
    const finishPending=window.AdminBookingUX?.begin?.();
    const refresh=async()=>{
      invalidateRootRead();
      window.dispatchEvent(new CustomEvent('member-admin:native-booking-day-invalidated'));
      const [dateRefreshed]=await Promise.all([loadRootEditDay(day.date),refreshRootQueue()]);
      return dateRefreshed;
    };
    try {
      const action=kind==='items'?'admin.booking.participants.items.update':'admin.booking.participants.technicians.update';
      const result=await native.request(action,{bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,participants});
      if(!relevant()) return;
      if(result?.bookingId!==booking.bookingId)
        throw clientError('API_RESPONSE_UNCERTAIN','無法核對儲存結果，請查看更新後的預約。');
      closeModal(true);
      if(await refresh() && rootBookingQueueVisible() && state.rootEditSelectedDate===day.date)
        showMessage(els.bookingAdminQueueMessage,'預約已更新。','success');
    } catch(error) {
      if(!relevant() || rootQueueDenied(error)) return;
      if(['BOOKING_CONFLICT','API_RESPONSE_UNCERTAIN','BOOKING_NOT_FOUND','BOOKING_CANCELLATION_PENDING'].includes(error?.code)){
        closeModal(true);
        await refresh();
        if(rootBookingQueueVisible() && state.rootEditSelectedDate===day.date)
          showMessage(els.bookingAdminQueueMessage,error?.message||'請核對最新預約後再試。','error');
      } else showMessage(message,error?.message||'操作失敗。','error');
    } finally {state.busy=false;finishPending?.();}
  }

  function participantEditPrimarySettings() {
    const rootDay=window.NativeAdminWorkbench&&state.rootEditDay;
    const settings=rootDay?.settings||state.booking.settings;
    const primaryId=String((rootDay?rootDay.primaryTechnicianId:state.booking.primaryTechnicianId)||'');
    const configured=rootDay?rootDay.primaryTechnicianIds:settings?.primaryTechnicianIds;
    const modern=Array.isArray(configured);
    const primaryIds=[...new Set((modern?configured:[primaryId]).map(id=>String(id||'')).filter(Boolean))];
    return {
      required:settings?.requirePrimaryTechnician!==false, primaryId, primaryIds, modern,
      designationLabel:'活動專屬技師',
    };
  }

  function openParticipantItemsEditor(booking, group, participantIndex) {
    if (!canEditParticipant(booking,'items')) return window.alert('這筆預約目前無法修改服務項目。');
    const participant = group?.participants?.[participantIndex];
    const catalog = (state.catalog.services || []).filter((service) => service.serviceId !== STORE_SERVICE_ID);
    if (!participant || !catalog.length) return window.alert('目前沒有可供管理員選擇的服務項目。');
    const {required,primaryIds,designationLabel}=participantEditPrimarySettings();
    const soloPrimary=group.participants.length===1&&required&&primaryIds.length>0;
    const staff = state.booking.technicians || [];
    const assignedId = String(participant.technicianId || '');
    const needsReassignment = soloPrimary && !primaryIds.includes(assignedId);
    // A valid existing alternate owns the service catalog. Only a historical
    // ordinary/unassigned booking may repair services for a future designation.
    const candidatePrimaries = soloPrimary ? staff.filter(t => t.isActive && primaryIds.includes(String(t.technicianId)) &&
      (needsReassignment || String(t.technicianId)===assignedId)) : [];
    if (soloPrimary && !candidatePrimaries.length) return window.alert(designationLabel+'目前不可用，無法修改服務項目。');
    const assigned = needsReassignment && assignedId ? staff.find(t => String(t.technicianId) === assignedId) : null;

    const current = new Map((participant.items || []).map((item) => [String(item.serviceId || ''), Math.max(1, Number(item.quantity || 1))]));
    const services = soloPrimary ? catalog.filter(service =>
      (service.isActive !== false || current.has(String(service.serviceId))) &&
      candidatePrimaries.some(t=>technicianOffersService(t, participant.gender, service)) &&
      (!assigned || technicianOffersService(assigned, participant.gender, service))
    ) : catalog;
    const excludedSaved = soloPrimary && [...current.keys()].some(id => !services.some(service => String(service.serviceId) === id));
    els.bookingAdminCrudModalTitle.textContent = `${participantLabel(participantIndex)}｜修改項目`;
    els.bookingAdminCrudModalBody.innerHTML = '<form class="booking-admin-form booking-participant-items-form"><p class="booking-admin-time">只修改這一位的預約項目與數量；系統會重新計算整筆預約時間。</p><div data-participant-item-rows style="display:grid;gap:10px"></div><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">儲存修改</button></div></form>';
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    if(window.NativeAdminWorkbench) form.dataset.nativeBookingEdit='true';
    const rows = form.querySelector('[data-participant-item-rows]');
    if (soloPrimary && (!services.length || excludedSaved || needsReassignment)) {
      const note = document.createElement('p');
      note.setAttribute('role', 'status');
      note.textContent = !services.length
        ? (needsReassignment && assigned ? '原技師與'+designationLabel+'目前沒有共同符合的服務，無法先修改項目。' : designationLabel+'目前沒有符合這位預約人條件的服務，無法儲存。')
        : needsReassignment
        ? '這筆預約尚未安排'+designationLabel+'。請先儲存符合條件的服務，再使用「修改此位技師」完成改派。取消不會改動原預約。'
        : '原預約有不符合'+designationLabel+'資格的服務，無法保留。請確認合適的項目再儲存；取消不會改動原預約。';
      rows.before(note);
      if (!services.length) form.querySelector('button[type="submit"]').disabled = true;
    }

    const checkboxes = [];
    const editableRows = [];
    services.forEach((service) => {
      const name = String(service.serviceType || '').trim() || '其他';
      const row = document.createElement('div');
      row.className = 'booking-admin-toggle';
      row.style.alignItems = 'center';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = String(service.serviceId || '');
      checkbox.checked = current.has(checkbox.value);
      const text = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = `${service.title}${service.isActive ? '' : '（目前停用）'}`;
      const meta = document.createElement('small');
      meta.textContent = `${Number(service.durationMinutes || 0)} 分鐘／份 · ${formatMoney(service.priceAmount)}`;
      text.append(title, meta);
      const quantity = document.createElement('select');
      quantity.innerHTML = '<option value="1">1 份</option><option value="2">2 份</option>';
      quantity.value = String(current.get(checkbox.value) || 1);
      quantity.setAttribute('aria-label', title.textContent + ' 數量');
      quantity.disabled = !checkbox.checked;
      checkbox.addEventListener('change', () => { quantity.disabled = !checkbox.checked; });
      row.append(checkbox, text, quantity);
      editableRows.push({ category:name, title:title.textContent, service, row, check:checkbox });
      checkboxes.push(checkbox);
    });
    window.BookingServiceCategoryPicker.mountEditableRows(rows, editableRows, participantIndex, (state.catalog.serviceTypes || []).map(type => type.name));

    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const selected = checkboxes.filter(checkbox => checkbox.checked).map((checkbox) => ({
        serviceId: checkbox.value,
        quantity: Number(checkbox.closest('[data-editable-service-row]')?.querySelector('select')?.value || 1),
      }));
      if (!selected.length) return showMessage(form.querySelector('[data-modal-message]'), '請至少選擇一個預約項目。', 'error');
      if (soloPrimary && !candidatePrimaries.some(t=>selected.every(item=>{
        const service=services.find(s=>String(s.serviceId)===item.serviceId);
        return service && technicianOffersService(t,participant.gender,service);
      }))) return showMessage(form.querySelector('[data-modal-message]'), '請選擇可由同一位'+designationLabel+'完成的服務項目。', 'error');

      const participants = (group.participants || []).map((person, index) => ({
        position: Number(person.position || index + 1),
        items: index === participantIndex
          ? selected
          : (person.items || []).map((item) => ({
              serviceId: String(item.serviceId || ''),
              quantity: Math.max(1, Number(item.quantity || 1)),
            })),
      }));

      await submitParticipantEdit(booking,'items',participants,async () => operationsRequest('admin.booking.participants.items.update', {
        bookingId: booking.bookingId,
        expectedUpdatedAt: booking.updatedAt,
        ...window.BookingPricePublishing?.payload(state.config,{participants},services) || {participants},
      }, true));
    });
    showModal();
  }

  function openParticipantTechnicianEditor(booking, group, participantIndex) {
    if (!canEditParticipant(booking,'technician')) return window.alert('這筆預約目前無法修改預約技師。');
    const {required,primaryIds,modern,designationLabel}=participantEditPrimarySettings();
    const groupEdit=participantIndex===null;
    const people=group?.participants || [];
    const primaryTechnicianId=primaryIds[0]||'';
    const soloPrimary=people.length===1&&required&&primaryIds.length>0;
    const multiple=modern&&primaryIds.length>1;
    const lockedToPrimary=soloPrimary&&!multiple;
    const requiredNotice='每筆預約至少一位服務對象須預約活動專屬技師，才能成立預約。';
    const positions=groupEdit ? people.map((_,index)=>index) : [participantIndex];
    if (!positions.length || positions.some(index=>!people[index])) return;

    const technicians = (state.booking.technicians || [])
      .slice()
      .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'));
    const activePrimary=lockedToPrimary&&technicians.some(t=>t.isActive&&String(t.technicianId)===primaryTechnicianId);
    const compatible=(person,t)=>t.isActive&&(person.items||[]).filter(item=>String(item.serviceId||'')!==STORE_SERVICE_ID).every(item=>{
      const service=(state.catalog.services||[]).find(s=>String(s.serviceId)===String(item.serviceId));
      return service&&technicianOffersService(t,person.gender,service);
    });
    const soloChoices=soloPrimary&&multiple ? technicians.filter(t=>primaryIds.includes(String(t.technicianId))&&compatible(people[0],t)) : [];
    if (!technicians.length && required) return window.alert('目前沒有可用技師，請先到預約人數與技師設定新增技師。');

    els.bookingAdminCrudModalTitle.textContent = groupEdit ? '同時修改多人技師' : `${participantLabel(participantIndex)}｜修改技師`;
    els.bookingAdminCrudModalBody.innerHTML = '<form class="booking-admin-form"><p class="booking-admin-time"></p><div data-technician-choices></div><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel class="button button-outline" type="button">取消</button><button class="button button-dark" type="submit">儲存修改</button></div></form>';
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    if(window.NativeAdminWorkbench) form.dataset.nativeBookingEdit='true';
    form.querySelector('.booking-admin-time').textContent = soloPrimary
      ? ((lockedToPrimary?activePrimary:soloChoices.length>0) ? '這筆只有一位預約人，須安排'+designationLabel+'。儲存時會重新檢查服務資格及時段。'
        : designationLabel+'目前不可用，無法修改技師。')
      : !required
      ? '目前不必預約'+designationLabel+'也能成立預約，可選其他技師或現場安排。同一筆多人預約不可重複指定同一位技師；儲存時重新檢查時段衝突。'
      : requiredNotice+'同一筆多人預約不可重複指定同一位技師；儲存時重新檢查時段衝突。';
    const container=form.querySelector('[data-technician-choices]');
    const selects=new Map(positions.map(index=>{
      const currentId=String(people[index].technicianId || '');
      const label=document.createElement('label');
      label.textContent=groupEdit ? `${participantLabel(index)}技師` : '預約技師';
      const select=document.createElement('select');
      select.dataset.participantTechnician='';
      const onsite=document.createElement('option');
      onsite.value='';
      onsite.textContent=soloPrimary?(lockedToPrimary?designationLabel+'目前不可用':'請選擇'+designationLabel):'現場安排';
      if(!soloPrimary || (lockedToPrimary&&!activePrimary) ||
         (multiple&&soloPrimary&&!soloChoices.some(t=>String(t.technicianId)===currentId)))select.appendChild(onsite);
      technicians.filter(item=>lockedToPrimary
        ? item.isActive&&String(item.technicianId)===primaryTechnicianId
        : soloPrimary&&multiple ? soloChoices.includes(item)
        : String(item.technicianId||'')===currentId || (multiple?compatible(people[index],item):item.isActive)).forEach(technician=>{
        const option=document.createElement('option');
        option.value=String(technician.technicianId || '');
        const primary=option.value && primaryIds.includes(option.value);
        option.textContent=`${String(technician.name || '未命名技師')}${primary ? '（'+designationLabel+'）' : ''}${technician.isActive ? '' : '（目前停用）'}`;
        select.appendChild(option);
      });
      if (!soloPrimary && currentId && ![...select.options].some(option=>option.value===currentId)) {
        const current=document.createElement('option');
        current.value=currentId;
        current.textContent=`${people[index].technicianName || '原技師'}（保留原指派）`;
        select.appendChild(current);
      }
      select.value=lockedToPrimary?(activePrimary?primaryTechnicianId:''):[...select.options].some(option=>option.value===currentId)?currentId:'';
      select.disabled=lockedToPrimary;
      label.appendChild(select);
      container.appendChild(label);
      return [index,select];
    }));

    if(soloPrimary&&!(lockedToPrimary?activePrimary:soloChoices.length>0))form.querySelector('button[type="submit"]').disabled=true;
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const participants = (group.participants || []).map((person, index) => ({
        position: Number(person.position || index + 1),
        technicianId: selects.has(index) ? String(selects.get(index).value || '') : String(person.technicianId || ''),
      }));
      const selectedIds = participants.map((person) => person.technicianId).filter(Boolean);
      if (new Set(selectedIds).size !== selectedIds.length) {
        return showMessage(form.querySelector('[data-modal-message]'), '同一筆多人預約不可重複指定同一位技師。', 'error');
      }
      if (required && primaryIds.length && !primaryIds.some(id=>selectedIds.includes(id))) {
        return showMessage(form.querySelector('[data-modal-message]'), requiredNotice, 'error');
      }

      await submitParticipantEdit(booking,'technician',participants,async () => operationsRequest('admin.booking.participants.technicians.update', {
        bookingId: booking.bookingId,
        expectedUpdatedAt: booking.updatedAt,
        participants,
      }, true));
    });
    showModal();
  }

  function participantItemsLabel(items) {
    const rows = Array.isArray(items) ? items : [];
    if (!rows.length) return '—';
    return rows.map((item) => {
      const title = String(item?.serviceTitle || '預約項目');
      const quantity = Math.max(1, Number(item?.quantity || 1));
      return quantity > 1 ? `${title} × ${quantity}` : title;
    }).join('、');
  }

  function participantLabel(index) {
    const names = ['第一', '第二', '第三', '第四', '第五', '第六', '第七', '第八', '第九', '第十'];
    return `${names[index] || `第 ${index + 1} `}位預約`;
  }

  function bookingContactName(booking) {
    const surname = String(booking?.contactSurname || '').trim();
    const label = salutationLabel(booking?.contactSalutation);
    if (surname && label) return `${surname}${label}`;
    return '未取得預約人資料';
  }

  function salutationLabel(value) {
    if (value === 'mr') return '先生';
    if (value === 'ms') return '小姐';
    return '';
  }

  function formatBookingDateSummary(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return String(value || '—');
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const weekday = WEEKDAY_LABELS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] || '';
    return `${month}/${day}（${weekday}）`;
  }

  function canSettleNativeBooking(booking) {
    return booking.status==='confirmed' && booking.bookingSource==='member' &&
      Boolean(booking.updatedAt) && !booking.receiptSubmissionId &&
      booking.frontdeskReplacement!==true && canEditBooking(booking);
  }

  function nativeBookingNote(card,booking) {
    const existing=card.querySelector('.booking-admin-note-field textarea');
    if (existing) return existing;
    const note = document.createElement('label');
    note.className = 'booking-admin-note-field';
    note.textContent = '管理端說明（選填）';
    const textarea = document.createElement('textarea');
    textarea.rows = 2;
    textarea.maxLength = 500;
    textarea.value = booking.adminNote || '';
    note.append(textarea);
    card.insertBefore(note,card.querySelector(':scope > .booking-admin-actions'));
    return textarea;
  }

  function renderNativeCompletionAction(card, booking, origin) {
    const textarea=nativeBookingNote(card,booking);
    const actions = card.querySelector(':scope > .booking-admin-actions') || document.createElement('div');
    actions.className = 'booking-admin-actions';
    const button = actionButton('確認服務完成', 'button button-dark', async () => {
      const generation = window.BusinessContext?.generation;
      const current = () => window.BusinessContext?.generation === generation && rootBookingQueueVisible() &&
        origin.current() && card.isConnected && card.open && window.NativeAdminWorkbench?.getSession();
      if (button.disabled || state.busy || !current()) return;
      button.disabled = true;
      try {
        const result = await operationsRequest('admin.booking.status.complete.preview',{
          bookingId: booking.bookingId, expectedUpdatedAt: booking.updatedAt,
        });
        if (!current()) return;
        if (result?.booking?.bookingId !== booking.bookingId || result.booking.status !== 'confirmed' ||
            !Array.isArray(result.group?.participants)) throw clientError('API_RESPONSE_ERROR','無法確認結算明細。');
        openCompletionPreview({...result.booking,updatedAt:booking.updatedAt},textarea.value,result.group,{...origin,current});
      } catch (error) {
        if (current() && !rootQueueDenied(error)) showMessage(els.bookingAdminQueueMessage,error?.message || '無法讀取結算明細。','error');
      } finally { button.disabled = false; }
    });
    actions.append(button);
    if (!card.contains(actions)) card.append(actions);
  }

  function completionPreviewData(booking, group) {
    const serviceById = new Map((state.catalog.services || []).map((service) => [String(service.serviceId || ''), service]));
    const snapshotById = new Map(bookingVisibleItems(booking).map((item) => [String(item.serviceId || ''), item]));
    const typeByName = new Map((state.catalog.serviceTypes || []).map((type) => [String(type.name || '').trim().toLowerCase(), type]));
    const typeMinutes = new Map();
    const primaryTechnicianId = String(state.booking.primaryTechnicianId || '');
    const configured = Array.isArray(group?.primaryTechnicianIds) ? group.primaryTechnicianIds : state.booking.settings?.primaryTechnicianIds;
    const modern = Array.isArray(configured);
    const primaryIds = new Set(modern ? configured : [primaryTechnicianId].filter(Boolean));
    const rawPeople = Array.isArray(group?.participants) ? group.participants : [];
    let serviceMinutes = 0;
    let allServiceMinutes = 0;
    let totalAmount = 0;
    let hasDurationDifference = false;

    const people = rawPeople.map((person, index) => {
      const isPrimary = Boolean(primaryIds.has(String(person.technicianId || ''))
        || (!modern && person.isPrimaryTechnician === true));
      let personMinutes = 0;
      let personAmount = 0;
      let eligibleMinutes = 0;
      const items = (Array.isArray(person.items) ? person.items : [])
        .filter((item) => String(item.serviceId || '') !== STORE_SERVICE_ID)
        .map((item) => {
          const serviceId = String(item.serviceId || '');
          const snapshot = snapshotById.get(serviceId);
          const catalog = serviceById.get(serviceId);
          const quantity = Math.max(1, Number(item.quantity ?? 1) || 1);
          // Zero is meaningful here; never use || to replace a stored 0-minute snapshot.
          const unitMinutes = Math.max(0, Number(item.unitDurationMinutes ?? snapshot?.unitDurationMinutes ?? catalog?.durationMinutes ?? 0) || 0);
          const unitPrice = Math.max(0, Number(item.unitPriceAmount ?? snapshot?.unitPriceAmount ?? catalog?.priceAmount ?? 0) || 0);
          const subtotalMinutes = unitMinutes * quantity;
          const subtotalAmount = unitPrice * quantity;
          const serviceType = String(snapshot?.serviceType || item.serviceType || catalog?.serviceType || '');
          const countsTowardMembership = Boolean(snapshot?.countsTowardMembership ?? item.countsTowardMembership ?? catalog?.countsTowardMembership ?? true);
          const isEligible = isPrimary && countsTowardMembership && group?.normalRewardFriend?.eligible !== false;
          personMinutes += subtotalMinutes;
          personAmount += subtotalAmount;
          if (isEligible) {
            eligibleMinutes += subtotalMinutes;
            serviceMinutes += subtotalMinutes;
            const typeKey = serviceType.trim().toLowerCase();
            if (typeKey) typeMinutes.set(typeKey, (typeMinutes.get(typeKey) || 0) + subtotalMinutes);
          }
          if (catalog && Number(catalog.durationMinutes) !== unitMinutes) hasDurationDifference = true;
          return {
            title: String(item.serviceTitle || snapshot?.serviceTitle || catalog?.title || '預約項目'),
            serviceType, quantity, unitMinutes, subtotalMinutes, unitPrice, subtotalAmount,
            countsTowardMembership, isEligible,
          };
        });
      allServiceMinutes += personMinutes;
      totalAmount += personAmount;
      return {
        label: participantLabel(index)+(person.friendName ? ' · ' + person.friendName : ''),
        gender: globalThis.BookingCopyText?.participantGender?.(person,index,booking.firstParticipantGender) || '',
        technicianName: String(person.technicianName || '現場安排'),
        isPrimary, items, personMinutes, personAmount, eligibleMinutes,
        storeServiceMinutes: Math.max(0, Number(person.storeServiceMinutes || 0)),
        memberNote: String(person.memberNote || ''),
      };
    });
    const rewards = [];
    let totalRewardPoints = 0;
    typeMinutes.forEach((minutes, typeKey) => {
      const type = typeByName.get(typeKey);
      const perPoint = Number(type?.rewardMinutesPerPoint || 0);
      const cardId = String(type?.rewardPointCardId || '');
      if (!perPoint || !cardId) return;
      const points = Math.floor(minutes / perPoint);
      if (points < 1) return;
      totalRewardPoints += points;
      rewards.push({
        typeName: String(type?.name || typeKey),
        minutes, perPoint, points,
        pointCardTitle: String(type?.rewardPointCardTitle || '指定集點卡'),
      });
    });
    return {
      people, activityExclusiveCount:primaryIds.size,
      hasParticipantDetails: people.length > 0 && people.every((person) => person.items.length > 0), hasDurationDifference,
      serviceMinutes, allServiceMinutes, totalAmount,
      scheduleMinutes: Math.max(0, Number(booking.totalDurationMinutes ?? group?.totalDurationMinutes ?? 0) || 0),
      hasStoreReserveDifference: group?.totalDurationMinutes != null && booking.totalDurationMinutes != null
        && Number(group.totalDurationMinutes) !== Number(booking.totalDurationMinutes),
      rewards, totalRewardPoints,
    };
  }


  function openCompletionPreview(booking, adminNote, group = state.booking.groups?.[booking.bookingId], native = null) {
    const preview = completionPreviewData(booking, group);
    const multipleExclusive = preview.activityExclusiveCount > 1;
    const pendingBenefits = Array.isArray(booking.benefits)
      ? booking.benefits.filter((benefit) => benefit.status === 'pending') : [];
    els.bookingAdminCrudModalTitle.textContent = '完成結算預覽';
    const itemRows = preview.people.map((person, index) => {
      const rows = person.items.map((item) => `
        <div class="booking-completion-preview-item">
          <div class="booking-completion-preview-item-main">
            <div class="booking-completion-preview-item-name">
              <strong>${escapeHtml(item.title)}</strong>
              <small>${escapeHtml(item.serviceType || '未分類')}</small>
            </div>
            <p>${item.unitMinutes} 分鐘／份 × ${item.quantity} 份 = <strong>${item.subtotalMinutes} 分鐘</strong></p>
            <p>單價 ${formatMoney(item.unitPrice)} × ${item.quantity}</p>
          </div>
          <strong class="booking-completion-preview-item-amount">${formatMoney(item.subtotalAmount)}</strong>
        </div>`).join('');
      return `<section class="booking-completion-preview-person" aria-label="${escapeHtml(person.label)}的預約項目">
        <header class="booking-completion-preview-person-heading">
          <span class="booking-completion-preview-person-index" aria-hidden="true">${index + 1}</span>
          <div><h4>${escapeHtml(person.label)}</h4><p>技師：${escapeHtml(person.technicianName)}</p><p>性別：${globalThis.BookingCopyText?.genderLabel(person.gender) || '未填'}</p></div>
          ${person.isPrimary ? '<span class="booking-completion-preview-primary">活動專屬技師</span>' : ''}
        </header>
        ${person.memberNote ? `<div class="booking-completion-preview-person-note"><strong>個別備註</strong><p>${escapeHtml(person.memberNote)}</p></div>` : ''}
        <div class="booking-completion-preview-list">${rows || '<p class="booking-completion-preview-empty">本位沒有服務項目。</p>'}</div>
        <div class="booking-completion-preview-person-total">
          <span>服務 ${person.personMinutes} 分鐘</span>
          <strong>小計 ${formatMoney(person.personAmount)}</strong>
        </div>
      </section>`;
    }).join('');
    const benefitRows = pendingBenefits.length
      ? pendingBenefits.map((benefit) => `<div data-business-requires="booking ${benefit.kind === 'points' ? 'points' : 'events'}" class="booking-completion-preview-benefit-row">
          <div><strong>${escapeHtml(bookingBenefitDisplayTitle(benefit))}</strong><p>${escapeHtml(bookingBenefitKindLabel(benefit))}</p></div>
          <span class="booking-completion-preview-pending">待核銷</span>
        </div>`).join('')
      : '<p class="booking-completion-preview-empty">本次沒有使用票券。</p>';
    const caution = !preview.hasParticipantDetails
      ? '<p class="booking-completion-preview-warning" role="alert">無法取得逐位預約項目，為避免計入錯誤，請關閉畫面並重新同步預約資料後再結算。</p>' : '';
    const differenceNote = preview.hasDurationDifference
      ? '<p class="booking-completion-preview-warning">部分項目的預約快照分鐘數不同於目前項目設定；預覽及結算以當時保存的單位分鐘為準，請先核對實際服務時數。</p>' : '';
    const reserveNote = preview.hasStoreReserveDifference
      ? '<p class="booking-completion-preview-warning">店內預留分鐘設定已變動；預約占用時間依建立預約時保存的分鐘及原時段，不會改用目前設定。</p>' : '';
    els.bookingAdminCrudModalBody.innerHTML = `
      <form class="booking-admin-form booking-completion-preview"${native ? ' data-native-booking-settlement' : ''}>
        <section class="booking-completion-preview-section" aria-labelledby="bookingCompletionInfoTitle">
          <h3 id="bookingCompletionInfoTitle"><span aria-hidden="true">01</span> 預約資料</h3>
          <dl class="booking-completion-preview-context">
            <div><dt>${group?.normalRewardFriend ? (multipleExclusive ? '已辨識的同行獎勵會員' : '正常獎勵會員') : '受服務會員'}</dt><dd>${escapeHtml(group?.normalRewardFriend ? (group.normalRewardFriend.eligible ? group.normalRewardFriend.name : '同行好友目前不符合獎勵資格') : group?.serviceRecipientName || booking.memberDisplayName || '會員')}</dd></div>
            <div><dt>預約人</dt><dd>${escapeHtml(booking.memberDisplayName || '會員')}${booking.memberCode ? `（${escapeHtml(booking.memberCode)}）` : ''}</dd></div>
            <div><dt>預約日期</dt><dd>${escapeHtml(booking.bookingDate || '—')}</dd></div>
            <div><dt>預約時段</dt><dd>${escapeHtml(booking.startTime || '—')}–${escapeHtml(booking.endTime || '—')}</dd></div>
            <div><dt>聯絡人</dt><dd>${escapeHtml(bookingContactName(booking))}</dd></div>
            <div><dt>聯絡電話</dt><dd>${escapeHtml((window.BookingContactPhone?.format(booking.contactPhone) ?? booking.contactPhone) || '未提供電話')}</dd></div>
            <div><dt>預約人數</dt><dd>${preview.people.length || '資料未取得'} 位</dd></div>
          </dl>
          ${booking.memberNote ? `<div class="booking-completion-preview-note"><strong>會員備註</strong><p>${escapeHtml(booking.memberNote)}</p></div>` : ''}
          ${adminNote ? `<div class="booking-completion-preview-note"><strong>管理端備註</strong><p>${escapeHtml(adminNote)}</p></div>` : ''}
          ${group?.normalRewardFriend ? '<p class="booking-completion-preview-assignment">活動專屬技師服務由此同行好友完成，正常獎勵歸符合資格的好友本人；預約本人不取得該服務的獎勵或同行加成。'+(multipleExclusive?'此處僅顯示一位已辨識的同行獎勵對象，完整獎勵以結算結果為準。':'')+'</p>' : ''}
          ${group?.serviceRecipientMemberCode ? `<p class="booking-completion-preview-assignment">好友代約：受服務會員 ${escapeHtml(group.serviceRecipientMemberCode)}；票券使用預約建立者的資產。</p>` : ''}
        </section>
        <section class="booking-completion-preview-section" aria-labelledby="bookingCompletionItemsTitle">
          <h3 id="bookingCompletionItemsTitle"><span aria-hidden="true">02</span> 預約項目</h3>
          <div class="booking-completion-preview-people">${itemRows || '<p class="booking-completion-preview-empty">無法取得逐位服務明細。</p>'}</div>
          <div class="booking-completion-preview-grand-total"><span>服務總金額（未扣優惠）</span><strong>${formatMoney(preview.totalAmount)}</strong></div>
        </section>
        <section class="booking-completion-preview-section" data-business-requires="booking points|events" aria-labelledby="bookingCompletionTicketsTitle">
          <h3 id="bookingCompletionTicketsTitle"><span aria-hidden="true">03</span> 票券使用資料 <small>${pendingBenefits.length} 張</small></h3>
          <div class="booking-completion-preview-list">${benefitRows}</div>
        </section>
        ${caution}
        ${differenceNote}
        ${reserveNote}
        <div data-disabled-member-settlement class="form-message hidden" role="alert">
          <strong>此用戶已停用，確定要結算嗎？</strong>
          <p>完成後不發點、不累積會員時數，也不核銷待使用優惠。會員仍維持停用。</p>
        </div>
        <div data-modal-message class="form-message hidden"></div>
        <div class="booking-admin-modal-actions">
          <button data-cancel class="button button-outline" type="button">返回</button>
          <button data-confirm-disabled-member class="button button-dark hidden" type="button">確定結算（不發會員獎勵）</button>
          <button class="button button-dark" type="submit" ${preview.hasParticipantDetails ? '' : 'disabled'}>確認完成並結算</button>
        </div>
      </form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    const submit = form.querySelector('[type="submit"]');
    const confirmDisabled = form.querySelector('[data-confirm-disabled-member]');
    const warning = form.querySelector('[data-disabled-member-settlement]');
    const generation = window.BusinessContext?.generation;
    const complete = async (options = {}) => {
      if (generation !== window.BusinessContext?.generation || (native && !native.current())) {
        throw clientError('BUSINESS_FORBIDDEN', '商家已切換，請重新讀取預約。');
      }
      try {
        const result = await operationsRequest('admin.booking.status.complete', {
          bookingId: booking.bookingId, expectedUpdatedAt: booking.updatedAt, adminNote, ...options,
        }, true);
        if (native && (result?.booking?.bookingId!==booking.bookingId || result.booking.status!=='completed'))
          throw clientError('API_RESPONSE_UNCERTAIN','無法確認結算結果，請重新讀取預約紀錄，不要重送。');
      } catch (error) {
        if (native && error?.code === 'API_RESPONSE_UNCERTAIN') {
          submit.disabled = true;
          confirmDisabled.disabled = true;
          if (native.current()) native.invalidate();
        } else if (native && native.current() && rootQueueDenied(error)) {
          closeModal(true);
        }
        throw error;
      }
      if (native && native.current()) {
        submit.disabled = true;
        confirmDisabled.disabled = true;
        if (!await native.refresh() && generation===window.BusinessContext?.generation &&
            rootBookingQueueVisible() && window.NativeAdminWorkbench?.getSession() &&
            native.viewIsSelected()) {
          if (native.current()) native.invalidate();
          showMessage(els.bookingAdminQueueMessage,native.reloadHint,'error');
        }
      }
    };
    confirmDisabled.addEventListener('click', async () => {
      if (confirmDisabled.disabled) return;
      confirmDisabled.disabled = true;
      await runModalAction(() => complete({ confirmDisabledMember: true }),!native);
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!preview.hasParticipantDetails) return;
      if (submit.disabled) return;
      await runModalAction(async () => {
        try { await complete(); }
        catch (error) {
          if (error?.code !== 'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED') throw error;
          submit.disabled = true;
          submit.classList.add('hidden');
          warning.classList.remove('hidden');
          confirmDisabled.classList.remove('hidden');
          confirmDisabled.focus();
          return false;
        }
      },!native);
    });
    showModal();
  }

  async function bookingRiskRequest(action, body) {
    if(action!=='get'&&!canUseBookingSetting('risk'))throw new Error('目前沒有調整爽約與預約限制的權限。');
    const revision=riskAccessRevision, scope=window.BusinessContext?.generation;
    const result = await bookingRequest('admin.booking.risk.'+action, body, action !== 'get');
    if (revision!==riskAccessRevision || scope!==window.BusinessContext?.generation) return null;
    if (result?.policy) { state.booking.noShowRisk = result; updateNoShowButtons(); }
    return result;
  }

  window.addEventListener('pagehide',()=>clearTimeout(state.noShowReviewTimer));
  window.addEventListener('pageshow',updateNoShowButtons);

  function scheduleNoShowReviewBoundary() {
    clearTimeout(state.noShowReviewTimer);
    const policy=state.booking.noShowRisk?.policy;
    const now=Date.now();let next=Infinity;
    // Cancellation starts at the stored appointment time, independently of
    // the optional no-show grace period. Both use one queue deadline.
    for(const button of document.querySelectorAll('[data-pending-cancel-at]')){
      const start=Number(button.dataset.pendingCancelAt);
      const early=now<start;
      if(button.hidden!==early){
        button.hidden=early;
        button.disabled=early;
        button.classList.toggle('hidden',early);
      }
      if(early)next=Math.min(next,start);
    }
    if(policy?.enabled===true&&Number.isInteger(policy.grace_minutes)&&policy.grace_minutes>=0){
      const rows=[...(state.rootStatusResult?.bookings||[]),...(state.rootEditDay?.bookings||[]),...(state.booking.bookings||[])];
      for(const button of document.querySelectorAll('[data-no-show-id]')){
        const booking=rows.find(row=>String(row.bookingId)===button.dataset.noShowId);
        if(!booking)continue;
        const deadline=bookingStartMs(booking)+policy.grace_minutes*60000;
        if(Number.isFinite(deadline)&&deadline>=now)next=Math.min(next,deadline+1);
      }
    }
    // timer-policy: deadline; reason=refresh cancellation at appointment start and no-show after its grace; cleanup=next queue render or pagehide; test=admin-human.spec.cjs
    if(Number.isFinite(next))state.noShowReviewTimer=setTimeout(updateNoShowButtons,Math.min(2147483647,Math.max(1,next-now)));
  }

  function updateNoShowButtons() {
    for(const button of document.querySelectorAll('[data-no-show-id]')) {
      const booking=[...(state.rootStatusResult?.bookings||[]),...(state.rootEditDay?.bookings||[]),...(state.booking.bookings||[])].find(b=>String(b.bookingId)===button.dataset.noShowId);
      if(!booking) continue;
      const reason=noShowUnavailableReason(booking, state.booking.noShowRisk?.policy);
      const visibleReason=noShowDisplayReason(reason);
      button.disabled=Boolean(reason)||state.busy;button.title=visibleReason;
      button.setAttribute('aria-label',visibleReason ? `爽約：${visibleReason}` : '爽約');
    }
    scheduleNoShowReviewBoundary();
  }

  function noShowDisplayReason(reason) {
    return reason === NO_SHOW_EARLY_REASON ? '' : reason;
  }

  function noShowUnavailableReason(booking, policy = {}) {
    if (booking.receiptSubmissionId || String(booking.requestId || '').startsWith('receipt-register:')) return '快照請使用獨立審核流程。';
    if (!['pending', 'confirmed'].includes(booking.status)) return '只有待確認或已確認的一般預約可標記。';
    if (booking.cancellationRequestedAt && !booking.cancellationReviewedAt) return '預約資料尚未更新，請重新讀取後再操作。';
    const start = bookingStartMs(booking);
    if (!Number.isFinite(start)) return '缺少有效預約開始時間，請先核對排程。';
    const grace = policy.enabled && Number.isInteger(policy.grace_minutes) && policy.grace_minutes >= 0 ? policy.grace_minutes : 0;
    return start + grace * 60000 >= Date.now() ? grace > 0 ? `超過預約時間 ${grace} 分鐘寬限後才能標記爽約。` : NO_SHOW_EARLY_REASON : '';
  }

  function bookingStartMs(booking) {
    const raw = String(booking.startAt || '');
    if (!raw) return NaN;
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}+08:00`);
  }

  function pendingCancelStart(booking, verifiedPending=false) {
    // Only the dedicated root pending queue omits the source and already
    // restricts results to member bookings. All other views supply it.
    if (booking.status !== 'pending' || !booking.updatedAt || !canEditBooking(booking) ||
        (booking.rootReview && !canEditBooking(booking.rootReview)) ||
        !(booking.bookingSource === 'member' || (verifiedPending && !booking.bookingSource)) ||
        booking.frontdeskReplacement || booking.receiptSubmissionId || String(booking.requestId || '').startsWith('receipt-register:') ||
        window.BusinessWorkspace?.canCancelBooking?.() !== true) return NaN;
    return bookingStartMs(booking);
  }

  function nativeBookingBenefitsRights(){
    const ws=window.BusinessWorkspace;
    return ws?.allows('booking')===true
      ? ['points','events'].filter(feature=>ws.allows(feature)===true).join(',')
      : '';
  }

  function renderNativeBookingBenefitsAction(card,booking,origin,verifiedPending=false){
    const rights=nativeBookingBenefitsRights();
    if(!rights||!canEditBooking(booking)||!booking.updatedAt||!(booking.bookingSource==='member'||(verifiedPending&&booking.status==='pending'&&!isPhoneBooking(booking)))||
        booking.receiptSubmissionId||String(booking.requestId||'').startsWith('receipt-register:')||
        booking.frontdeskReplacement===true)return;
    const actions=card.querySelector(':scope > .booking-admin-actions')||document.createElement('div');
    actions.className='booking-admin-actions';
    const button=actionButton('修改預約票券','button button-outline',()=>{
      const scope=window.BusinessContext?.generation, generation=state.rootQueueGeneration;
      const selected=()=>scope===window.BusinessContext?.generation&&generation===state.rootQueueGeneration&&
        rootBookingQueueVisible()&&state.queueMode==='standard'&&origin.viewIsSelected()&&
        Boolean(window.NativeAdminWorkbench?.getSession())&&rights===nativeBookingBenefitsRights();
      // An equivalent read can replace the view object while retaining this
      // versioned card. A changed booking instead removes and replaces the card.
      const current=()=>selected()&&card.open&&card.isConnected;
      if(state.busy||!current()||!els.bookingAdminCrudModal.classList.contains('hidden'))return;
      openBookingBenefitsModal(booking,{...origin,rights,current,selected,
        allowsKind:kind=>rights.split(',').includes(kind==='event'?'events':kind==='points'?'points':'')});
    });
    card.addEventListener('toggle',()=>{if(!card.open&&nativeBenefitsCurrent&&!nativeBenefitsCurrent())closeModal(true);});
    button.dataset.bookingBenefitsAction='true';
    actions.append(button);
    if(!card.contains(actions))card.append(actions);
  }

  // Equivalent queue or day reads replace row objects but retain versioned cards.
  function sameBookingVersion(row, booking) {
    return row?.status === booking.status && row.bookingId === booking.bookingId && row.updatedAt === booking.updatedAt;
  }

  function cancellationNeedsRefresh(error) {
    return ['API_RESPONSE_UNCERTAIN','BOOKING_CONFLICT','BOOKING_NOT_FOUND','BOOKING_CANCELLATION_PENDING','INVALID_BOOKING_TRANSITION'].includes(error?.code);
  }

  function renderNativeDirectCancelAction(card,booking,origin,verifiedPending=false) {
    const pending=booking.status==='pending';
    const start=pendingCancelStart(booking,verifiedPending);
    if (pending ? !Number.isFinite(start) :
        booking.status!=='confirmed' || !canEditBooking(booking) || !booking.updatedAt ||
        booking.receiptSubmissionId || !['member','phone'].includes(booking.bookingSource)) return;
    const note=nativeBookingNote(card,booking);
    const actions=card.querySelector(':scope > .booking-admin-actions') || document.createElement('div');
    actions.className='booking-admin-actions';
    const button=actionButton(isPhoneBooking(booking)?'取消登記預約':'取消預約','button button-danger',async()=>{
      const scope=window.BusinessContext?.generation, generation=state.rootQueueGeneration;
      const selected=()=>scope===window.BusinessContext?.generation && generation===state.rootQueueGeneration &&
        rootStatusOrDateSelected();
      const rootStatusOrDateSelected=()=>rootBookingQueueVisible() && state.queueMode==='standard' &&
        origin.viewIsSelected() && Boolean(window.NativeAdminWorkbench?.getSession());
      const current=()=>selected() && origin.current() && card.open && card.isConnected;
      if (button.disabled || state.busy || !current()) return;
      if (pending && !(pendingCancelStart(booking,verifiedPending)<=Date.now())) return;
      const forgetPending=()=>{
        invalidateRootRead();
        state.booking.bookings=state.booking.bookings.filter(row=>!sameBookingVersion(row,booking));
        renderBookings();
        renderStats();
        window.dispatchEvent(new Event('member-admin:native-booking-day-invalidated'));
      };
      const message=els.bookingAdminQueueMessage;
      const finishPending=window.AdminBookingUX?.begin?.();
      state.busy=true;
      button.disabled=true;
      clearMessage(message);
      let retryAllowed=true;
      try {
        const result=await window.NativeAdminWorkbench.request('admin.booking.status.cancel',{
          bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,adminNote:note.value,
        });
        if(!current())return;
        if(result?.booking?.bookingId!==booking.bookingId||result.booking.status!=='cancelled')
          throw clientError('API_RESPONSE_UNCERTAIN','無法確認取消結果，請重新讀取預約，不要重送。');
        retryAllowed=false;
        if(pending){
          forgetPending();
          window.dispatchEvent(new Event('native-admin:booking-committed'));
        }
        const fresh=await origin.refresh();
        if(!selected())return;
        if(!fresh)origin.invalidate();
        showMessage(message,fresh?'已取消預約。':'已取消預約，請重新讀取目前的預約。',fresh?'success':'error');
      } catch(error) {
        if(!current()||rootQueueDenied(error))return;
        if(cancellationNeedsRefresh(error)){
          retryAllowed=false;
          if(pending)forgetPending();
          if(!verifiedPending)origin.invalidate();
        }
        showMessage(message,error?.message||'無法取消預約。','error');
      } finally {
        if(retryAllowed&&current())button.disabled=false;
        state.busy=false;
        finishPending?.();
        if(pending && selected())updateNoShowButtons();
      }
    });
    if(pending)button.dataset.pendingCancelAt=String(start);
    actions.append(button);
    if(!card.contains(actions))card.append(actions);
  }

  function renderNativeNoShowAction(card,booking,origin,verifiedPending=false) {
    if (!canEditBooking(booking) || !booking.updatedAt || booking.receiptSubmissionId ||
        booking.frontdeskReplacement===true || !(booking.bookingSource==='member' || (verifiedPending&&booking.status==='pending'))) return;
    const textarea=nativeBookingNote(card,booking);
    let revision=0;
    card.addEventListener('toggle',()=>{ if (!card.open) revision++; });
    const actions=card.querySelector(':scope > .booking-admin-actions') || document.createElement('div');
    actions.className='booking-admin-actions';
    const submit=actionButton('爽約','button button-danger',async()=>{
      if (submit.disabled || state.busy) return;
      const scope=window.BusinessContext?.generation, generation=state.rootQueueGeneration, sequence=revision;
      const viewIsSelected=()=>scope===window.BusinessContext?.generation && generation===state.rootQueueGeneration &&
        rootBookingQueueVisible() && state.queueMode==='standard' && origin.viewIsSelected() &&
        Boolean(window.NativeAdminWorkbench?.getSession());
      const current=()=>viewIsSelected() && origin.current() && card.open && card.isConnected && revision===sequence;
      if (!current()) return;
      submit.disabled=true;
      try {
        // Read the current policy only on action, not once per row or from an
        // earlier workbench. Missing rules never read as 'policy disabled'.
        const result=await window.NativeAdminWorkbench.request('admin.booking.risk.get',{});
        if (!current() || state.busy || !els.bookingAdminCrudModal.classList.contains('hidden')) return;
        const policy=result?.policy;
        if (typeof policy?.enabled!=='boolean' ||
          (policy.enabled&&(!Number.isInteger(policy.grace_minutes)||policy.grace_minutes<0||policy.grace_minutes>1440)))
          throw clientError('API_RESPONSE_ERROR','無法確認爽約規則，請重新讀取。');
        const forgetPending=()=>{
          invalidateRootRead();
          const bookings=state.booking.bookings;
          state.booking.bookings=bookings.filter(row=>row.bookingId!==booking.bookingId);
          if (state.booking.bookings.length!==bookings.length) renderBookings();
          renderStats();
        };
        openNoShow(booking,textarea.value,{policy,current,viewIsSelected,refresh:origin.refresh,forgetPending,
          invalidate:()=>{forgetPending();origin.invalidate();}});
      } catch(error) {
        if (current()&&!rootQueueDenied(error))
          showMessage(els.bookingAdminQueueMessage,error?.message||'無法讀取爽約規則，請重新讀取。','error');
      } finally { submit.disabled=Boolean(noShowUnavailableReason(booking,state.booking.noShowRisk?.policy)); }
    });
    const reason=noShowUnavailableReason(booking,state.booking.noShowRisk?.policy);
    const visibleReason=noShowDisplayReason(reason);
    submit.dataset.noShowId=booking.bookingId;
    submit.disabled=Boolean(reason);
    submit.title=visibleReason;
    if(visibleReason)submit.setAttribute('aria-label','爽約：'+visibleReason);
    actions.append(submit);
    if(!card.contains(actions))card.append(actions);
  }

  function renderNoShowRestoreAction(card,booking,origin=null) {
    if(booking.status!=='no_show'||!booking.updatedAt||!canUseBookingSetting('risk')||booking.receiptSubmissionId||isPhoneBooking(booking))return;
    card.append(actionButton('撤銷爽約','button button-outline',()=>openNoShowRestore(booking,origin)));
  }

  function openNoShowRestore(booking,origin) {
    if(state.busy||!canUseBookingSetting('risk')||origin&&!origin.current())return;
    const scope=window.BusinessContext?.generation;
    const current=()=>scope===window.BusinessContext?.generation&&canUseBookingSetting('risk')&&(!origin||origin.current());
    els.bookingAdminCrudModalTitle.textContent='撤銷爽約';
    els.bookingAdminCrudModalBody.innerHTML='<form class="booking-admin-form"><p>撤銷後將回到確認預約，重新核對這次爽約造成的計次及限制，保留原操作紀錄。</p><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel type="button" class="button button-outline">返回</button><button type="submit" class="button button-dark">確認撤銷</button></div></form>';
    const form=els.bookingAdminCrudModalBody.querySelector('form');
    form.querySelector('[data-cancel]').addEventListener('click',closeModal);
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(state.busy||!form.reportValidity()||!current())return;
      const submit=form.querySelector('[type=submit]');submit.disabled=true;
      let succeeded=false;
      await runModalAction(async()=>{
        if(origin){
          const result=await window.NativeAdminWorkbench.request('admin.booking.status.no-show-restore',{bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt});
          if(result?.booking?.bookingId!==booking.bookingId||result.booking.status!=='confirmed')throw clientError('API_RESPONSE_UNCERTAIN','無法確認是否已撤銷，請重新讀取預約。');
        }else{
          await bookingRiskRequest('revoke',{bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt});
        }
        if(!current())return false;
        succeeded=true;
      },!origin);
      if(succeeded&&scope===window.BusinessContext?.generation){setFilter('confirmed');}
      else submit.disabled=!current();
    });
    showModal();
  }

  function openNoShow(booking, adminNote, native=null) {
    const policy = native?.policy ?? state.booking.noShowRisk?.policy;
    const reason = noShowUnavailableReason(booking,policy);
    if (reason) { showMessage(els.bookingAdminQueueMessage, reason, 'error'); return; }
    els.bookingAdminCrudModalTitle.textContent = '確認標記爽約';
    const validThreshold = Number.isInteger(policy?.threshold_count) && policy.threshold_count > 0 &&
      Number.isInteger(policy?.lookback_days) && policy.lookback_days > 0 &&
      Number.isInteger(policy?.duration_count) && policy.duration_count > 0 && ['weeks','months'].includes(policy.duration_unit);
    const impact = policy?.enabled ? `爽約會依目前政策計次（寬限 ${Number(policy.grace_minutes) || 0} 分鐘）。${validThreshold ? `最近 ${policy.lookback_days} 天達 ${policy.threshold_count} 次，限制新線上預約 ${policy.duration_count} ${policy.duration_unit==='weeks'?'週':'個月'}。` : '達門檻時限制新的線上預約。'}` : '爽約制度目前停用；仍保留本次紀錄，不依政策執行限制。';
    const parseTaipei = raw => {
      const text=String(raw||'');
      return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text)?text:text+'+08:00');
    };
    const start=parseTaipei(booking.startAt),end=parseTaipei(booking.endAt);
    const fdate=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'});
    const ftime=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const startText=Number.isFinite(start.getTime())?fdate.format(start)+' '+ftime.format(start):'未提供';
    const endText=Number.isFinite(end.getTime())?(Number.isFinite(start.getTime())&&fdate.format(start)===fdate.format(end)?ftime.format(end):fdate.format(end)+' '+ftime.format(end)):'未提供';
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form booking-no-show-confirm"${native?' data-native-booking-no-show':''}><section class="booking-no-show-summary" aria-label="預約摘要"><strong>${escapeHtml(booking.memberDisplayName || '會員')}</strong><span>${escapeHtml(booking.memberCode || '')}</span><strong>${escapeHtml(startText)}–${escapeHtml(endText)}</strong><small>預約編號：${escapeHtml(booking.bookingId || '')}</small></section><section class="booking-no-show-impact"><strong>標記後的影響</strong><p>${escapeHtml(impact)}</p><p>不核銷票券、不扣點；僅解除本筆未使用票券的保留。</p></section><label class="booking-no-show-check"><input type="checkbox" required><span>我已人工核對，確認這筆預約爽約。</span></label><div data-modal-message class="form-message hidden"></div><div class="booking-admin-modal-actions"><button data-cancel type="button" class="button button-outline">返回</button><button type="submit" class="button button-danger" disabled>確認標記爽約</button></div></form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('form');
    form.querySelector('[data-cancel]').addEventListener('click', closeModal);
    const check=form.querySelector('input[type=checkbox]'), submit=form.querySelector('[type=submit]');
    let submitLocked=false;
    const updateSubmit=()=>{submit.disabled=submitLocked||!check.checked||state.busy||Boolean(native&&!native.current());};
    check.addEventListener('change',updateSubmit);
    form.addEventListener('submit', async e => {
      e.preventDefault(); if (!check.checked || !form.reportValidity() || state.busy || submit.disabled) return;
      submit.disabled=true; submit.textContent='正在標記…';
      if (!native) {
        await runModalAction(() => bookingRequest('admin.booking.status.update', {
          bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,status:'no_show',adminNote,
        }, true));
        submit.disabled=!check.checked;submit.textContent='確認標記爽約';
        return;
      }
      let requiresRead=false;
      if (!native.current()) {
        submitLocked=true;
        showMessage(form.querySelector('[data-modal-message]'),'預約頁面已變更，請重新讀取。','error');
        return;
      }
      await runModalAction(async()=>{
        try {
          const result=await window.NativeAdminWorkbench.request('admin.booking.status.no-show',{
            bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,adminNote,
          });
          if (result?.booking?.bookingId!==booking.bookingId || result.booking.status!=='no_show')
            throw clientError('API_RESPONSE_UNCERTAIN','無法確認是否已標記，請先更新預約清單。');
        } catch(error) {
          if (!native.current()) return false;
          if (rootQueueDenied(error)) return false;
          if (['API_RESPONSE_UNCERTAIN','BOOKING_CONFLICT','BOOKING_NOT_FOUND','BOOKING_CANCELLATION_PENDING'].includes(error?.code)) {
            requiresRead=true;
            native.invalidate();
          }
          // The native path must not refresh the rest of the workbench or
          // replay business writes on conflict. Keep the message in this form.
          showMessage(form.querySelector('[data-modal-message]'),error?.message||'無法標記爽約。','error');
          return false;
        }
        if (!native.current()) return false;
        native.forgetPending();
        const fresh=await native.refresh();
        if (!native.viewIsSelected()) return false;
        if (!fresh) {
          native.invalidate();
          showMessage(els.bookingAdminQueueMessage,'已標記爽約，請重新讀取預約。','error');
        }
      },false);
      submitLocked=requiresRead||!native.current();
      updateSubmit();
      submit.textContent='確認標記爽約';
    });
    showModal();
  }


  // Rejection is a conscious review action. Keep its reason and on-site
  // interval together in one dialog; the database independently checks both.
  function openRejectionModal(booking, adminNote) {
    const date = String(booking.bookingDate || booking.startAt || '').slice(0,10);
    const start = String(booking.startTime || String(booking.startAt || '').slice(11,16)).slice(0,5);
    const end = String(booking.endTime || String(booking.endAt || '').slice(11,16)).slice(0,5);
    const originalDuration = Number(booking.totalDurationMinutes)
      || Math.round((Date.parse(booking.endAt) - Date.parse(booking.startAt)) / 60000);
    const minutes = value => /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(String(value))
      ? Number(value.slice(0,2))*60 + Number(value.slice(3,5)) : null;
    const cadenceApi = window.FrontdeskConflictCadence;
    const cadence = cadenceApi.effective(state.booking.frontdeskConflictPolicy);
    const businessDay = Date.parse(date+'T00:00:00Z');
    const startDay = Date.parse(String(booking.startAt || '').slice(0,10)+'T00:00:00Z');
    const offset = Number.isFinite(businessDay) && Number.isFinite(startDay)
      ? Math.max(0, Math.min(1, Math.round((startDay-businessDay)/86400000))) : 0;
    const originalStart = minutes(start) === null ? null : minutes(start) + offset*1440;
    const originalEnd = originalStart !== null && originalDuration > 0
      ? originalStart + originalDuration : null;
    // Use this booking's already-authenticated participant snapshot, not the
    // business-wide technician roster. SQL revalidates the same list on submit.
    const group = state.booking.groups[booking.bookingId] || {};
    const primaryTechnicianId = String(state.booking.primaryTechnicianId || '');
    const configured = Array.isArray(group.primaryTechnicianIds) ? group.primaryTechnicianIds : state.booking.settings?.primaryTechnicianIds;
    const modern = Array.isArray(configured);
    const primaryIds = new Set(modern ? configured : [primaryTechnicianId].filter(Boolean));
    const bookedPeople = Array.isArray(group.participants) ? [...group.participants] : [];
    if (!bookedPeople.length && booking.technicianId) bookedPeople.push({
      technicianId: booking.technicianId, technicianName: booking.technicianName || '預約技師',
    });
    const candidateMap = new Map();
    for (const person of bookedPeople) {
      const id = String(person.technicianId || '');
      if (!id || primaryIds.has(id) || (!modern && person.isPrimaryTechnician === true) || candidateMap.has(id)) continue;
      candidateMap.set(id, { id, name: String(person.technicianName || '預約技師') });
    }
    const bookedVacationTechnicians = [...candidateMap.values()];

    // Both reviewer surfaces use the same authenticated merchant policy.
    // The form is recreated from the latest booking bootstrap, not cached HTML.
    const policy = state.booking.rejectionSettings;
    // Preserve the existing review behavior during rolling deployments or
    // against a legacy bootstrap fixture that predates rejectionSettings.
    const legacyReasons = [
      { id:'technician_leave', label:'預約中有休假技師', requiresConflictTime:false, hasVacationTechnicians:true },
      { id:'unrecorded_phone_booking', label:'該時段已被現場人員預約但未登記', requiresConflictTime:true, hasVacationTechnicians:false },
    ];
    const reasonItems = Array.isArray(policy?.reasons)
      ? policy.reasons.filter(item => item && item.enabled !== false) : legacyReasons;
    const reasonTitle = String(policy?.dropdownTitle || '請選擇拒絕原因').trim() || '請選擇拒絕原因';
    const selectedRule = () => reasonItems.find(item => item.id === reason.value);
    els.bookingAdminCrudModalTitle.textContent = '拒絕預約';
    els.bookingAdminCrudModalBody.innerHTML = `<form class="booking-admin-form" data-admin-rejection-form novalidate>
      <p class="booking-admin-time">請先選擇拒絕原因，再確認送出。</p>
      <section class="booking-admin-settings-block" aria-label="原預約資料">
        <strong>原預約資料</strong>
        <p>預約日期：${escapeHtml(date || '—')}</p>
        <p>原預約時間：${escapeHtml(start || '—')} – ${escapeHtml(end || '—')}</p>
        <p>原預約總時長：${Number.isFinite(originalDuration) && originalDuration > 0 ? originalDuration+' 分鐘' : '未提供'}</p>
      </section>
      <label>${escapeHtml(reasonTitle)}<select data-rejection-reason aria-label="${escapeHtml(reasonTitle)}" required>
        <option value="">${escapeHtml(reasonTitle)}</option>
        ${reasonItems.map(item => `<option value="${escapeHtml(String(item.id))}">${escapeHtml(String(item.label))}</option>`).join('')}
      </select></label>
      <section data-admin-vacation-technicians class="booking-admin-settings-block" hidden>
        <strong>選擇休假的技師（可多選）</strong>
        <p class="booking-admin-time">僅顯示本筆預約已指派、非活動專屬技師的人員；至少選擇一位，最多 10 位。</p>
        <div data-admin-vacation-options></div>
      </section>
      <section data-admin-vacation-preview class="booking-admin-settings-block" hidden>
        <strong>會員端拒絕說明預覽</strong>
        <p data-admin-vacation-description></p>
      </section>
      <section data-rejection-phone hidden>
        <h4>登記電話／現場預約</h4>
        <p class="booking-admin-time">預約日期沿用原訂單（${escapeHtml(date || '—')}）。請選擇實際衝突的預約時間及服務總時長。預約相接也算衝突；開始時間可選原預約結束時間。</p>
        <label>衝突預約時間（每 ${cadence.startStep} 分鐘）<select data-rejection-time aria-label="衝突預約時間"></select></label>
        <label>衝突預約總時長（每次加 ${cadence.durationStep} 分鐘）<select data-rejection-duration aria-label="衝突預約總時長"></select></label>
      </section>
      <div data-modal-message class="form-message hidden" role="alert" aria-live="polite"></div>
      <div class="booking-admin-modal-actions">
        <button data-cancel class="button button-outline" type="button">取消</button>
        <button data-submit class="button button-danger" type="submit">確認不通過</button>
      </div>
    </form>`;
    const form = els.bookingAdminCrudModalBody.querySelector('[data-admin-rejection-form]');
    const reason = form.querySelector('[data-rejection-reason]');
    const phone = form.querySelector('[data-rejection-phone]');
    const vacationPanel = form.querySelector('[data-admin-vacation-technicians]');
    const vacationList = form.querySelector('[data-admin-vacation-options]');
    const vacationPreview = form.querySelector('[data-admin-vacation-preview]');
    const vacationDescription = form.querySelector('[data-admin-vacation-description]');
    const vacationBoxes = new Map();
    const selectedVacationIds = () => [...vacationBoxes].filter(([, input]) => input.checked).map(([id]) => id);
    const time = form.querySelector('[data-rejection-time]');
    const duration = form.querySelector('[data-rejection-duration]');
    const feedback = form.querySelector('[data-modal-message]');
    const submit = form.querySelector('[data-submit]');
    for(const option of cadenceApi.starts(originalStart,originalEnd,cadence)){
      time.add(new Option(option,option));
    }
    for(const value of cadenceApi.durations(cadence)){
      duration.add(new Option(value+' 分鐘',String(value)));
    }
    time.value=time.options[0]?.value||'';
    duration.value = Array.from(duration.options).some(option=>Number(option.value)===originalDuration)
      ? String(originalDuration) : (duration.options[0]?.value || '');
    for (const technician of bookedVacationTechnicians) {
      const label = document.createElement('label');
      label.className = 'booking-admin-toggle';
      label.style.display = 'flex';
      label.style.gap = '10px';
      label.style.alignItems = 'center';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'vacationTechnicianIds';
      checkbox.value = technician.id;
      checkbox.setAttribute('aria-label', technician.name);
      checkbox.addEventListener('change', () => {
        if (selectedVacationIds().length > 10) {
          checkbox.checked = false;
          showMessage(feedback, '最多可勾選 10 位休假技師。', 'error');
        } else clearMessage(feedback);
        refresh();
      });
      label.append(checkbox, document.createTextNode(technician.name));
      vacationList.append(label);
      vacationBoxes.set(technician.id, checkbox);
    }
    if (!bookedVacationTechnicians.length) {
      const empty = document.createElement('p');
      empty.textContent = '本筆預約沒有可選擇的非活動專屬技師；請先確認預約技師分配。';
      vacationList.append(empty);
    }
    const validChoice = (select) => Array.from(select.options).some(option=>option.value===select.value);
    // Original booking bounds are inclusive, including boundary-only adjacency.
    // Overnight business-day times may live on the next calendar day.
    const overlapping = () => {
      const selected = minutes(time.value), total = Number(duration.value);
      return originalStart !== null && originalEnd !== null && originalEnd >= originalStart
        && selected !== null && validChoice(time) && validChoice(duration) && total > 0
        && [selected,selected+1440].some(candidate=>
          candidate >= originalStart && candidate <= originalEnd);
    };
    const refresh = () => {
      const isPhone = selectedRule()?.requiresConflictTime === true;
      const isVacation = selectedRule()?.hasVacationTechnicians === true;
      phone.hidden = !isPhone;
      vacationPanel.hidden = !isVacation;
      vacationPreview.hidden = !isVacation;
      const names = selectedVacationIds().map(id => bookedVacationTechnicians.find(tech => tech.id === id)?.name || '預約技師');
      vacationDescription.textContent = names.length
        ? `目前預約時間：${date.replace(/-/g, '/')} ${start}，${names.join('、')} 技師休假。`
        : '請先勾選休假技師，確認後將以原預約時間通知會員。';
      submit.textContent = isPhone ? '確認不通過並登記現場預約' : '確認不通過';
      // Keep the original clickable validation path for missing reason and
      // invalid walk-in time; only vacation selection has an explicit disabled
      // state, matching the frontdesk checkbox guard.
      submit.disabled = isVacation && !names.length;
      if (isPhone && !overlapping()) {
        showMessage(feedback,'請選擇原預約區間內的開始時間（含結束時間）。','error');
      } else clearMessage(feedback);
    };
    reason.addEventListener('change',refresh);
    time.addEventListener('change',refresh);
    duration.addEventListener('change',refresh);
    form.querySelector('[data-cancel]').addEventListener('click',()=>closeModal());
    let requestId = crypto.randomUUID();
    let previousPayload = '';
    form.addEventListener('submit',async (event)=>{
      event.preventDefault();
      if (state.busy) return;
      if (!selectedRule()) {
        showMessage(feedback,'請先選擇拒絕原因。','error'); reason.focus(); return;
      }
      const isPhone = selectedRule()?.requiresConflictTime === true;
      const isVacation = selectedRule()?.hasVacationTechnicians === true;
      const vacationTechnicianIds = isVacation ? selectedVacationIds() : [];
      if (isVacation && (!vacationTechnicianIds.length || vacationTechnicianIds.length > 10)) {
        showMessage(feedback, '請至少勾選一位休假技師（最多 10 位）。', 'error');
        vacationPanel.focus(); return;
      }
      if (isPhone && (!date || !validChoice(time) || !validChoice(duration))) {
        showMessage(feedback,'請選擇原預約區間內的衝突開始時間與服務總時長。','error'); return;
      }
      if (isPhone && !overlapping()) {
        showMessage(feedback,'現場預約開始時間不在原預約區間內，無法使用此原因拒絕。','error'); time.focus(); return;
      }
      const payload = {bookingId:booking.bookingId,expectedUpdatedAt:booking.updatedAt,
        status:'rejected',adminNote,rejectionReason:reason.value,
        ...(isVacation ? {vacationTechnicianIds} : {}),
        ...(isPhone ? {startTime:time.value,totalDurationMinutes:Number(duration.value)} : {})};
      const signature = JSON.stringify(payload);
      if (previousPayload && signature !== previousPayload) requestId = crypto.randomUUID();
      previousPayload = signature;
      await runModalAction(()=>bookingRequest(isPhone?'admin.booking.reject-walkin'
        :isVacation?'admin.booking.reject-vacation':'admin.booking.status.update',
        isPhone||isVacation?{...payload,requestId}:payload,true));
    });
    showModal(); reason.focus(); refresh();
  }

  async function updateBookingStatus(booking, status, adminNote, rejectionReason = '') {
    if(status==='rejected'&&!state.booking.rejectionSettings?.reasons?.some(item => item.id === rejectionReason && item.enabled !== false)){
      showMessage(els.bookingAdminQueueMessage,'請先選擇拒絕原因。','error');return;
    }
    if (status === 'completed') {
      const existingGroup=state.booking.groups?.[booking.bookingId];
      if (existingGroup?.participants?.some(person=>person.companionSelected===true)) {
        if(state.busy)return;
        const scope=window.BusinessContext?.generation;
        state.busy=true;
        const finishPending=window.AdminBookingUX?.begin?.();
        try {
          const fresh=await groupDetailsRequest('admin.booking.group.details',{bookingIds:[booking.bookingId]});
          if(window.BusinessContext?.generation!==scope)return;
          const group=fresh?.bookingGroups?.[booking.bookingId];
          if(!group||!Object.hasOwn(group,'normalRewardFriend'))throw clientError('API_RESPONSE_ERROR','無法確認同行好友的獎勵資格，請重新讀取。');
          openCompletionPreview(booking,adminNote,group);
        }catch(error){
          if(window.BusinessContext?.generation===scope)showMessage(els.bookingAdminQueueMessage,error?.message||'無法讀取結算資料。','error');
        }finally{state.busy=false;finishPending?.();}
        return;
      }
      openCompletionPreview(booking, adminNote);
      return;
    }
    const payload = { bookingId: booking.bookingId, expectedUpdatedAt: booking.updatedAt, status, adminNote, ...(status==='rejected'?{rejectionReason}:{}) };
    if (booking.status !== 'pending' || status !== 'cancelled')
      return runPageAction(els.bookingAdminQueueMessage, () => bookingRequest('admin.booking.status.update', payload, true));

    const session = window.MemberAdminSession?.get?.();
    const scope = { generation: window.BusinessContext?.generation, business: state.config?.business, idToken: session?.idToken };
    const current = () => scope.generation === window.BusinessContext?.generation &&
      scope.business === state.config?.business && scope.idToken === window.MemberAdminSession?.get?.()?.idToken;
    let cancelled = false;
    await runPageAction(els.bookingAdminQueueMessage, async () => {
      try {
        const result = await requestFunction('booking-api', 'admin.booking.status.update', payload, true, scope);
        if (!current()) return;
        if (result?.booking?.bookingId !== booking.bookingId || result.booking.status !== 'cancelled')
          throw clientError('API_RESPONSE_UNCERTAIN', '無法確認取消結果，請重新讀取預約，不要重送。');
        cancelled = true;
        reconcilePendingCancellation(booking, result.booking);
      } catch (error) {
        if (current() && cancellationNeedsRefresh(error)) {
          reconcilePendingCancellation(booking);
          await refreshAll(false);
        }
        throw error;
      }
    });
    if (!current()) return;
    // The reload runs while busy. Restore eligibility on the other cards.
    updateNoShowButtons();
    if (cancelled && els.bookingAdminSyncStatus.classList.contains('error'))
      showMessage(els.bookingAdminQueueMessage, `已取消預約。清單同步失敗，請重新讀取。\n${els.bookingAdminSyncStatus.textContent}`, 'error');
  }

  function reconcilePendingCancellation(booking, result) {
    // Apply the acknowledged cancellation before the follow-up read can fail.
    // An uncertain outcome instead removes the stale action until that read.
    const rows = state.booking.bookings;
    const index = rows.findIndex(row => sameBookingVersion(row, booking));
    if (index < 0) return;
    // A prior bootstrap may still be fetching contacts. The normal queued
    // refresh will replace it without reintroducing that stale pending row.
    state.pendingCancelRevision++;
    if (result) rows[index] = { ...rows[index], ...result };
    else rows.splice(index, 1);
    renderBookings();
    renderStats();
    publishOperationalBookingSnapshot();
  }

  function setFilter(filter) {
    const next = ['pending','confirmed','completed','no_show','all'].includes(filter) ? filter : 'pending';
    if (window.NativeAdminWorkbench) {
      if (next!==state.filter) {
        clearRootStatus();
        if (ROOT_STATUS_FILTERS.has(next)) clearRootEditDay();
      }
      state.filter=next;
      applyFilterStyle();
      if (ROOT_STATUS_FILTERS.has(next)) void refreshRootStatus();
      else renderBookings();
      return;
    }
    state.filter=next;
    applyFilterStyle();
    renderBookings();
  }

  function handleSharedRealtimeInvalidation(event) {
    if (window.BusinessWorkspace?.allows('booking') === false) return;
    const detail = event?.detail || {};
    if (String(detail.clientType || '') !== 'admin') return;
    const scope = String(detail.scope || '');
    const type = String(detail.eventType || '');
    if ((scope !== 'all' && scope !== 'admin') || !type.startsWith('booking.')) return;
    if (state.realtimeTimer !== null) return;
    state.realtimeTimer = window.setTimeout(() => {
      state.realtimeTimer = null;
      if (state.loading || state.busy) {
        state.refreshQueued = true;
        return;
      }
      const catalogInvalidation = type.startsWith('booking.db.booking_services.')
        || type.startsWith('booking.db.booking_service_types.');
      if (els.bookingPanel?.classList.contains('hidden')) {
        if (catalogInvalidation) refreshCatalogOrBooking(false);
        else refreshBookingBadge();
      } else refreshAll(false, true);
    }, 500);
  }

  function setupRealtime() {
    if (isBackgroundE2ERunner() || state.realtimeListening) return;
    window.addEventListener('member-system:realtime-invalidation', handleSharedRealtimeInvalidation);
    state.realtimeListening = true;
  }

  function teardownRealtime() {
    if (state.realtimeTimer !== null) window.clearTimeout(state.realtimeTimer);
    state.realtimeTimer = null;
    if (state.realtimeListening) {
      window.removeEventListener('member-system:realtime-invalidation', handleSharedRealtimeInvalidation);
      state.realtimeListening = false;
    }
  }

  function actionButton(label, className, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.dataset.bookingAdminAction = String(label || 'action');
    button.addEventListener('click', handler);
    return button;
  }

  function bookingBenefitPresentation(benefit) {
    const kind = String(benefit?.kind || '');
    const kindLabel = ({ points: '集點卡票券', event: '活動票券', calendar: '會員活動' })[kind] || '預約票券';
    let sourceTitle = String(benefit?.cardTitle || '').trim();
    let ticketTitle = String(benefit?.title || '可用權益').trim() || '可用權益';

    if (kind === 'points') {
      const separator = ticketTitle.indexOf('｜');
      if (!sourceTitle && separator > 0) {
        sourceTitle = ticketTitle.slice(0, separator).trim();
        ticketTitle = ticketTitle.slice(separator + 1).trim() || '集點卡票券';
      } else if (sourceTitle && ticketTitle.startsWith(`${sourceTitle}｜`)) {
        ticketTitle = ticketTitle.slice(sourceTitle.length + 1).trim() || '集點卡票券';
      }
    }

    const status = String(benefit?.status || 'pending');
    let statusLabel = ({ pending: '待核銷', redeemed: '已核銷', applied: '已核銷', cancelled: '已取消' })[status] || status;
    if (status === 'cancelled' && benefit?.cancellationReason === 'booking_services_changed') statusLabel = '項目變更，已解除綁定';
    return { kind, kindLabel, sourceTitle, ticketTitle, status, statusLabel };
  }

  function bookingBenefitKindLabel(benefit) {
    return bookingBenefitPresentation(benefit).kindLabel;
  }

  function bookingBenefitDisplayTitle(benefit) {
    const view = bookingBenefitPresentation(benefit);
    return view.sourceTitle ? `${view.sourceTitle}｜${view.ticketTitle}` : view.ticketTitle;
  }

  function renderBookingBenefitCards(benefits) {
    const rows = (Array.isArray(benefits) ? benefits : [])
      .filter((benefit) => benefit?.kind === 'points' || benefit?.kind === 'event');
    if (!rows.length) return null;

    const section = document.createElement('section');
    section.className = 'booking-ticket-summary';
    section.dataset.businessRequires = 'booking points|events';
    section.setAttribute('aria-label', '使用票券');

    const heading = document.createElement('div');
    heading.className = 'booking-ticket-summary-heading';
    const headingTitle = document.createElement('strong');
    headingTitle.textContent = '使用票券';
    const count = document.createElement('span');
    count.className = 'booking-ticket-count';
    count.dataset.businessRequires = 'booking points events';
    count.textContent = `${rows.length} 張`;
    heading.append(headingTitle, count);

    const grid = document.createElement('div');
    grid.className = 'booking-ticket-grid';

    rows.forEach((benefit) => {
      const view = bookingBenefitPresentation(benefit);
      const ticket = document.createElement('article');
      ticket.className = `booking-ticket-card kind-${view.kind || 'other'}`;
      ticket.dataset.businessRequires = 'booking ' + (view.kind === 'points' ? 'points' : 'events');

      const top = document.createElement('div');
      top.className = 'booking-ticket-card-top';
      const kind = document.createElement('span');
      kind.className = 'booking-ticket-kind';
      kind.textContent = view.kindLabel;
      const status = document.createElement('span');
      status.className = `booking-ticket-status status-${view.status || 'pending'}`;
      status.textContent = view.statusLabel;
      top.append(kind, status);

      const body = document.createElement('div');
      body.className = 'booking-ticket-body';

      if (view.kind === 'points' && view.sourceTitle) {
        const sourceField = document.createElement('div');
        sourceField.className = 'booking-ticket-field booking-ticket-source';
        const sourceLabel = document.createElement('small');
        sourceLabel.textContent = '來源集點卡';
        const sourceValue = document.createElement('strong');
        sourceValue.textContent = view.sourceTitle;
        sourceField.append(sourceLabel, sourceValue);
        body.appendChild(sourceField);
      }

      const titleField = document.createElement('div');
      titleField.className = 'booking-ticket-field';
      const titleLabel = document.createElement('small');
      titleLabel.textContent = '票券名稱';
      const titleValue = document.createElement('strong');
      titleValue.textContent = view.ticketTitle;
      titleField.append(titleLabel, titleValue);
      body.appendChild(titleField);

      ticket.append(top, body);
      grid.appendChild(ticket);
    });

    section.append(heading, grid);
    return section;
  }

  function appendNote(card, text, admin) {
    const note = document.createElement('p');
    note.className = `booking-admin-note${admin ? ' admin' : ''}`;
    note.textContent = text;
    card.appendChild(note);
  }

  function showModal(settingsForm = '', serviceCatalogEditor = false) {
    const dialog = els.bookingAdminCrudModal;
    dialog.dataset.serviceCatalogEditor=String(serviceCatalogEditor);
    if (['type','service-create','service-draft'].includes(settingsForm)) dialog.dataset.bookingSettingsForm = settingsForm;
    else delete dialog.dataset.bookingSettingsForm;
    window.BusinessWorkspace?.syncBookingDialogAccess?.();
    if (dialog.inert) return false;
    dialog.classList.remove('hidden');
    return true;
  }
  function closeModal(force = false) {
    if (state.busy && force !== true) return;
    const dialog = els.bookingAdminCrudModal;
    nativeBenefitsCurrent=null;
    nativeCorrectionCurrent=null;
    phoneRequiredGuard?.clear();
    phoneMissingFields = undefined;
    dialog.classList.add('hidden');
    // A feature-level revocation can close this dialog before the catalog's access update.
    if(dialog.dataset.serviceCatalogEditor==='true'||els.bookingAdminCrudModalBody.querySelector('[data-phone-booking-form],[data-native-booking-edit],[data-native-phone-registration],[data-native-booking-settlement],[data-native-booking-no-show],[data-native-booking-benefits],[data-native-booking-correction]'))
      els.bookingAdminCrudModalBody.replaceChildren();
    delete dialog.dataset.serviceCatalogEditor;
    delete dialog.dataset.bookingSettingsForm;
    window.BusinessWorkspace?.syncBookingDialogAccess?.();
  }
  document.addEventListener('business-access-revoked',event=>{if(event.target.id==='bookingAdminCrudModal')closeModal(true);});
  function setSyncStatus(message, error) { els.bookingAdminSyncStatus.textContent = message; els.bookingAdminSyncStatus.classList.toggle('error', Boolean(error)); }
  function showMessage(element, message, type) { if (!element) return; element.textContent = message; element.className = `form-message ${type || ''}`; }
  function clearMessage(element) { if (!element) return; element.textContent = ''; element.className = 'form-message hidden'; }
  function formatDate(value) { const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '')); return match ? `${Number(match[1])}/${Number(match[2])}/${Number(match[3])}` : String(value || '—'); }
  function formatMoney(value) { const amount = Number(value || 0); return `NT$${Number.isFinite(amount) ? Math.max(0, Math.trunc(amount)).toLocaleString('zh-Hant-TW') : '0'}`; }
  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char])); }
  function escapeAttr(value) { return escapeHtml(value); }
  // The platform can select a panel before this lazy module loads.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
