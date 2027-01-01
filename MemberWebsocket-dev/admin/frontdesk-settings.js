(() => {
  'use strict';
  const mounted = new WeakSet();
  const active = new Map();
  const node = (tag, text, className) => {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    if (className) result.className = className;
    return result;
  };
  function mount({ root, request, business }) {
    if (mounted.has(root)) return;
    mounted.add(root);
    const details = node('details', '', 'frontdesk-settings');
    details.dataset.frontdeskSettings = 'true';
    details.append(node('summary', '櫃檯管理項目'));
    const status = node('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const content = node('div', '', 'frontdesk-settings-content');
    const reload = node('button', '重新整理', 'button button-outline');
    reload.type = 'button';
    const syncState = node('p', '尚未取得最新櫃檯設定。', 'frontdesk-sync-state');
    // The primary status is the sole live region; this is a visual sync hint.
    // Keep staff approvals in an independent tab; use the merchant API to
    // atomically save all edited staff rights instead of writing row by row.
    const tabs = node('div', '', 'frontdesk-settings-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '櫃檯設定分類');
    const historyPanel = node('section', '', 'frontdesk-history-panel');
    historyPanel.id = 'frontdesk-history-panel';
    historyPanel.setAttribute('role', 'tabpanel');
    historyPanel.hidden = true;
    content.id = 'frontdesk-line-panel';
    content.setAttribute('role', 'tabpanel');
    const assignedSource = node('div', '', 'frontdesk-shared-ops');
    assignedSource.dataset.frontdeskAssignedSource = '';
    assignedSource.hidden = true;
    content.append(assignedSource);
    const rejectionPanel = node('section', '', 'frontdesk-rejection-panel');
    rejectionPanel.id = 'frontdesk-rejection-panel';
    rejectionPanel.setAttribute('role', 'tabpanel');
    rejectionPanel.hidden = true;
    const staffPanel = node('section', '', 'frontdesk-staff-panel');
    staffPanel.id = 'frontdesk-staff-panel';
    staffPanel.setAttribute('role', 'tabpanel');
    staffPanel.hidden = true;
    const tabButtons = new Map();
    const historyKeys = new Set(['confirmed', 'rejected']);
    let selectedTab = 'line', historyEpoch = 0;
    for (const [key, title] of [['line', 'LINE 設定'], ['staff', '櫃檯人員申請與權限'], ['rejectionSettings', '拒絕預約設定'], ['confirmed', '確認預約'], ['rejected', '拒絕預約']]) {
      const tab = node('button', title, 'frontdesk-settings-tab');
      tab.type = 'button';
      tab.id = 'frontdesk-tab-' + key;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', key === 'line' ? content.id : key === 'staff' ? staffPanel.id : key === 'rejectionSettings' ? rejectionPanel.id : historyPanel.id);
      if (key === 'rejectionSettings') tab.hidden = true;
      tab.setAttribute('aria-selected', key === 'line' ? 'true' : 'false');
      tab.tabIndex = key === 'line' ? 0 : -1;
      tab.addEventListener('click', () => selectTab(key));
      tab.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        // Skip tabs hidden by an older server contract while navigating by keyboard.
        const keys = [...tabButtons].filter(([, item]) => !item.hidden).map(([name]) => name), at = keys.indexOf(key);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1 :
          (at + (event.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
        const target = tabButtons.get(keys[next]);
        target.focus();
        target.click();
      });
      tabButtons.set(key, tab);
      tabs.append(tab);
    }
    content.setAttribute('aria-labelledby', 'frontdesk-tab-line');
    staffPanel.setAttribute('aria-labelledby', 'frontdesk-tab-staff');
    rejectionPanel.setAttribute('aria-labelledby', 'frontdesk-tab-rejectionSettings');
    historyPanel.setAttribute('aria-labelledby', 'frontdesk-tab-confirmed');
    // <details> owns an internal content box in Chromium. Put all open-state
    // controls in one explicit grid instead of treating its children as grid
    // items: otherwise tab changes can reflow into different implicit tracks.
    const body = node('div', '', 'frontdesk-settings-body');
    body.append(status, syncState, reload, tabs, content, staffPanel, rejectionPanel, historyPanel);
    details.append(body);
    root.append(details);
    let data = null, busy = false, loading = false, pending = null, dirty = false, snapshot = '';
    let manualRefreshQueued = false, selectedReasonCategory = 'ordinary';
    let mutationEpoch = 0, historyForegroundLoads = 0;
    const historySnapshots = new Map();
    const channel = typeof window.BroadcastChannel === 'function'
      ? new window.BroadcastChannel('frontdesk-settings-v1') : null;
    const alive = () => details.isConnected;
    const visible = () => alive() && details.open && !document.hidden &&
      !details.closest('[role="tabpanel"]')?.hidden;
    function selectTab(key) {
      if (!tabButtons.has(key) || tabButtons.get(key).hidden || !alive()) return;
      selectedTab = key;
      historyEpoch++;
      content.hidden = key !== 'line';
      staffPanel.hidden = key !== 'staff';
      rejectionPanel.hidden = key !== 'rejectionSettings';
      historyPanel.hidden = !historyKeys.has(key);
      if (historyKeys.has(key)) historyPanel.setAttribute('aria-labelledby', 'frontdesk-tab-' + key);
      for (const [name, tab] of tabButtons) {
        const chosen = name === key;
        tab.setAttribute('aria-selected', String(chosen));
        tab.tabIndex = chosen ? 0 : -1;
      }
      if (historyKeys.has(key)) void loadHistory();
    }
    const formatActionAt = value => {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? '時間未提供' :
        date.toLocaleString('zh-TW', { timeZone:'Asia/Taipei', year:'numeric', month:'2-digit',
          day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
    };
    const displayStatus = value => ({pending:'待確認',confirmed:'已確認',
      rejected:'已拒絕',cancelled:'已取消',completed:'已完成',no_show:'爽約'}[value] || '其他狀態');
    // A staff action and its two current bookings have separate states.
    function markHistoryTone(section, booking, status) {
      if (!booking) return;
      if (status === 'no_show' || (status === 'pending' && !booking.cancellationPending &&
          booking.reviewKind !== 'modification')) section.dataset.bookingTone = status;
    }
    const rejectionText = value => ({
      technician_leave:'技師請假',
      unrecorded_phone_booking:'該時段已被現場人員預約但未登記'
    }[value] || (value ? '其他拒絕原因' : '未提供'));
    function bookingDetails(parent, booking) {
      if (!booking) {
        parent.append(node('p', '預約資料已不存在；操作紀錄仍保留。', 'frontdesk-history-muted'));
        return;
      }
      const date = booking.bookingDate || String(booking.startAt || '').slice(0, 10) || '—';
      const start = booking.startTime || String(booking.startAt || '').slice(11, 16) || '—';
      const end = booking.endTime || String(booking.endAt || '').slice(11, 16) || '—';
      const lines = [
        ['預約日期：', date],
        ['預約時間：', start + ' – ' + end],
        ['預約人：', booking.name || '—'],
        ['電話：', (window.BookingContactPhone?.format(booking.phone) ?? booking.phone) || '—'],
        ['預約人數：', Number.isFinite(Number(booking.partySize)) ? booking.partySize + ' 位' : '—']
      ];
      for (const [label, value] of lines) parent.append(node('p', label + value));
      const participants = Array.isArray(booking.participants) ? booking.participants : [];
      if (participants.length) {
        for (const person of participants) {
          const part = node('div', '', 'frontdesk-history-participant');
          part.append(node('strong', '第 ' + (Number(person.position) || 1) + ' 位預約'));
          const items = Array.isArray(person.services) ? person.services : [];
          for (const item of items) part.append(node('p', '預約項目：' + (item.title || '未命名項目') +
            (Number(item.quantity) > 1 ? ' × ' + item.quantity : '')));
          part.append(node('p', '預約技師：' + (person.technician || '現場安排')));
          if (person.note) part.append(node('p', '個別備註：' + person.note));
          parent.append(part);
        }
      } else {
        for (const item of Array.isArray(booking.services) ? booking.services : [])
          parent.append(node('p', '預約項目：' + (item.title || '未命名項目') +
            (Number(item.quantity) > 1 ? ' × ' + item.quantity : '')));
      }
      if (booking.note) parent.append(node('p', '預約備註：' + booking.note));
      if (booking.adminNote) parent.append(node('p', '管理備註：' + booking.adminNote));
    }
    async function loadHistory({ background = false } = {}) {
      if (!historyKeys.has(selectedTab) || !visible() || (background && historyForegroundLoads)) return;
      const statusKey = selectedTab, sequence = ++historyEpoch;
      if (!background) {
        historyForegroundLoads++;
        historySnapshots.delete(statusKey);
        delete historyPanel.dataset.renderedHistory;
        historyPanel.replaceChildren();
      }
      const heading = node('h3', statusKey === 'confirmed' ? '櫃檯確認預約紀錄' : '櫃檯拒絕預約紀錄');
      const hint = node('p', '依櫃檯實際處理時間排序，顯示最近 50 筆。預約明細為目前資料，並非操作當時的歷史快照。', 'frontdesk-history-muted');
      const state = node('p', '正在載入預約紀錄…', 'frontdesk-history-state');
      state.setAttribute('role', 'status');
      if (!background) historyPanel.append(heading, hint, state);
      try {
        const result = await request('platform.frontdesk.history.list', {status:statusKey});
        if (!alive() || historyEpoch !== sequence || selectedTab !== statusKey) return;
        const records = Array.isArray(result?.items) ? result.items : [];
        const nextHistory = JSON.stringify(records);
        if (background) {
          // Avoid replacing an unchanged list or stealing keyboard focus.
          if ((nextHistory === historySnapshots.get(statusKey) &&
               historyPanel.dataset.renderedHistory === nextHistory) ||
              (historyPanel.dataset.renderedHistory && historyPanel.contains(document.activeElement))) return;
          historyPanel.replaceChildren();
          historyPanel.append(heading, hint, state);
        }
        historySnapshots.set(statusKey, nextHistory);
        historyPanel.dataset.renderedHistory = nextHistory;
        state.textContent = records.length ? '已取得 ' + records.length + ' 筆櫃檯處理紀錄。' :
          (statusKey === 'confirmed' ? '尚無櫃檯確認預約紀錄。' : '尚無櫃檯拒絕預約紀錄。');
        for (const record of records) {
          const card = node('article', '', 'frontdesk-history-card');
          const booking = record.booking;
          card.append(node('h4', '預約編號：' + String(record.bookingId || '—')));
          card.append(node('p', '處理時間：' + formatActionAt(record.actionAt)));
          card.append(node('p', '處理人員：' + String(record.actorName || '櫃檯人員')));
          if (statusKey === 'rejected') card.append(node('p', '拒絕原因：' + (booking?.rejectionReasonLabel || rejectionText(record.rejectionReason))));
          const current = node('section', '', 'frontdesk-history-current');
          markHistoryTone(current, booking, record.currentStatus);
          if (record.currentStatus && record.currentStatus !== statusKey)
            current.append(node('p', '目前狀態：' + displayStatus(record.currentStatus) + '（與當時操作不同）',
              'frontdesk-history-state'));
          bookingDetails(current, booking);
          card.append(current);
          if (statusKey === 'rejected' && record.phoneBooking) {
            const replacement = node('section', '', 'frontdesk-history-replacement');
            replacement.append(node('h5', '後續登記的現場／電話預約'));
            markHistoryTone(replacement, record.phoneBooking, record.phoneBooking.status);
            if (replacement.dataset.bookingTone)
              replacement.append(node('p', '目前狀態：' + displayStatus(record.phoneBooking.status), 'frontdesk-history-state'));
            bookingDetails(replacement, record.phoneBooking);
            card.append(replacement);
          }
          historyPanel.append(card);
        }
      } catch (error) {
        if (!alive() || historyEpoch !== sequence || selectedTab !== statusKey) return;
        if (background) {
          syncState.textContent = '背景紀錄同步未完成，可使用「重新整理」再試。';
          return;
        }
        state.textContent = error.message || '無法取得預約紀錄。';
        const retry = node('button', '重試載入紀錄', 'button button-outline');
        retry.type = 'button';
        retry.addEventListener('click', () => void loadHistory());
        historyPanel.append(retry);
      } finally {
        if (!background) historyForegroundLoads--;
      }
    }
    function lock() {
      for (const control of details.querySelectorAll('input,textarea,select,button:not([role="tab"])')) {
        if (assignedSource.contains(control)) continue;
        control.disabled = busy || Boolean(pending) ||
          (control.name === 'notificationSource' && data?.notificationSource?.isMerchantSharedSource === true) ||
          (control.classList.contains('frontdesk-staff-save-all') && control.dataset.hasChanges !== 'true');
      }
      const retry = details.querySelector('[data-frontdesk-retry]');
      if (!busy && pending && retry) retry.disabled = false;
    }
    async function save(action, payload, button) {
      if (busy || (pending && pending.action !== action)) return;
      const body = pending?.body || { ...payload, requestId: crypto.randomUUID() };
      pending = { action, body };
      busy = true;
      // Any earlier GET belongs to a pre-mutation view. A late response
      // must never replace the result of this write after busy clears.
      mutationEpoch++;
      button.dataset.frontdeskRetry = 'true';
      lock();
      status.textContent = '正在確認並儲存櫃檯設定…';
      try {
        const result = await request(action, body);
        if (!alive()) return;
        pending = null;
        dirty = false;
        mutationEpoch++;
        snapshot = JSON.stringify([result.version, result.frontdesk, result.staff, result.notificationSource, result.pendingActivation]);
        data = result;
        render();
        if (action === 'platform.frontdesk.rejection-settings.save' && result.pendingActivation!==true) {
          // Refresh the booking review dialog in this tab without polling.
          window.dispatchEvent(new CustomEvent('member-admin:frontdesk-rejection-settings-updated'));
        }
        syncState.textContent = result.pendingActivation?'預存版本已儲存。':'最新版本已儲存並同步。';
        status.textContent = action==='platform.frontdesk.settings.discard'?'已撤回預存的櫃檯 LINE 設定，原設定不變。':
          result.pendingActivation?'已預存櫃檯設定，開通後才生效。':action === 'platform.frontdesk.staff.delete' ? '櫃檯帳號已移除；如需重新使用，須重新申請並審核。' :
          action === 'platform.frontdesk.staff.batch' ? '所有已修改的人員申請與權限已一次儲存。' :
           action === 'platform.frontdesk.rejection-settings.save' ? '拒絕預約與拒絕修改原因已一起儲存。' : '櫃檯設定與人員權限已儲存。';
        // Invalidate other open tabs; never send credentials or staff data.
        if(result.pendingActivation!==true)channel?.postMessage({ business });
      } catch (error) {
        if (!alive()) return;
        if (!error.uncertain) pending = null;
        else {
          button.textContent = '重試相同儲存操作';
          // A destructive retry must have the same accessible label as its
          // current action; the original per-person aria-label is now stale.
          if (action === 'platform.frontdesk.staff.delete') button.setAttribute('aria-label', '重試相同儲存操作');
        }
        status.textContent = error.message || '儲存失敗，請確認設定。';
      } finally {
        busy = false;
        if (alive()) lock();
      }
    }
    function field(name, label, help, value = '', required = true) {
      const wrap = node('label', label);
      const input = node('input');
      input.name = name;
      input.type = name === 'channelAccessToken' ? 'password' : 'text';
      input.autocomplete = name === 'channelAccessToken' ? 'new-password' : 'off';
      input.spellcheck = false;
      input.maxLength = name === 'channelAccessToken' ? 4000 : 120;
      input.value = value;
      input.required = required;
      input.id = 'frontdesk-' + name;
      input.pattern = name === 'liffId' ? '[0-9]{5,30}-(?:[A-Za-z0-9_]|-)+' :
        name.endsWith('ChannelId') ? '[0-9]{5,30}' : '.*';
      const guidance = node('small', help);
      guidance.id = input.id + '-help';
      input.setAttribute('aria-describedby', guidance.id);
      wrap.append(input, guidance);
      return { wrap, input };
    }
    function render() {
      const staffSearch = staffPanel.querySelector('[name="staffSearch"]')?.value || '';
      const staffFilter = staffPanel.querySelector('[name="staffFilter"]')?.value || 'all';
      // The assigned-source editor owns its own authorization, draft and save.
      // Keep it mounted when the local LINE/staff settings refresh.
      for (const child of [...content.children]) if (child !== assignedSource) child.remove();
      rejectionPanel.replaceChildren();
      staffPanel.replaceChildren();
      const cfg = data.frontdesk || {};
      const source = data.notificationSource || null;
      const usingDefault = source?.mode === 'default';
      const usingBorrowed = source?.mode === 'borrowed';
      const currentSource = usingBorrowed?'borrowed:'+(source.borrowedSourceTenantId || ''):usingDefault?'default':'custom';
      const hasRejectionSettings = Boolean(cfg.rejectionSettings && Array.isArray(cfg.rejectionSettings.reasons));
      const pendingActivation=data.pendingActivation===true;
      const canEditLine=!pendingActivation||data.canPreconfigureLine===true;
      tabButtons.get('line').textContent=pendingActivation&&!canEditLine?'櫃檯共用設定':'LINE 設定';
      for(const key of ['staff','confirmed','rejected'])tabButtons.get(key).hidden=pendingActivation;
      if(pendingActivation&&['staff','confirmed','rejected'].includes(selectedTab))selectTab('line');
      tabButtons.get('rejectionSettings').hidden = !hasRejectionSettings;
      if (!hasRejectionSettings && selectedTab === 'rejectionSettings') selectTab('line');
      const hasSettings = Boolean(cfg.liffId && (cfg.messagingChannelId || ((usingDefault || usingBorrowed) && source.enabled)));
      const overview = node('div', '', 'frontdesk-settings-overview');
      overview.append(node('strong', cfg.enabled === false ? '櫃檯入口已停用' :
        hasSettings ? '櫃檯已設定 LINE 入口' : '尚待完成櫃檯設定'));
      overview.append(node('p', cfg.enabled === false ? '此商家的櫃檯服務目前已停用，請檢查下方通知設定。' :
        hasSettings ? 'LINE 設定已儲存，可在下方修改。更換登入或通知 Channel 將要求櫃檯人員重新完成相關驗證。' :
        '先完成 LINE 登入與官方帳號設定，再審核櫃檯人員的使用申請。'));
      if(pendingActivation)content.append(node('p',canEditLine?'可預存櫃檯 LINE、抬頭、衝突時間與拒絕原因，開通後才套用。':
        '可預存櫃檯抬頭、衝突時間與拒絕原因，開通後才套用。','business-line-summary'));
      else content.append(overview);
      const form = node('form', '', 'frontdesk-config-form');
      const login = node('fieldset', '', 'frontdesk-setup-card');
      login.append(node('legend', '1. 櫃檯登入入口'));
      login.append(node('p', '設定櫃檯人員使用的 LINE 登入入口。可直接貼上完整 LIFF 網址，系統會擷取 ID。'));
      const entry = node('div', '', 'business-line-fields');
      const liff = field('liffId', '櫃檯 LIFF ID／入口網址', '可貼入 LIFF ID 或網址。取得位置：LINE Developers → LINE Login Channel → LIFF。', cfg.liffId || '');
      const channel = field('loginChannelId', '登入 Channel ID', '在 LINE Developers → LINE Login Channel → Basic settings 查看；貼入 LIFF 網址可自動帶入。', cfg.loginChannelId || '');
      // A saved LIFF is editable. The server validates ownership, version and
      // staff access before applying a change to the frontdesk identity.
      const normalizeLiff = () => {
        const raw = liff.input.value.trim();
        const match = /^(?:https:\/\/liff\.line\.me\/)?(\d{5,30}-[A-Za-z0-9_-]+)\/?$/.exec(raw);
        if (match) {
          liff.input.value = match[1];
          if (!channel.input.value.trim()) channel.input.value = match[1].split('-')[0];
        }
        channel.input.setCustomValidity(
          liff.input.value && channel.input.value && !liff.input.value.startsWith(channel.input.value + '-')
            ? 'LINE Login Channel ID 與 LIFF ID 不一致。' : ''
        );
      };
      liff.input.addEventListener('change', normalizeLiff);
      channel.input.addEventListener('input', normalizeLiff);
      entry.append(liff.wrap, channel.wrap);
      login.append(entry);
      const endpoint = location.origin + '/frontdesk/?business=' + encodeURIComponent(business);
      if(!pendingActivation)login.append(node('p', '櫃檯頁面網址（請貼到 LINE Developers 的 LIFF Endpoint URL 欄位）'));
      const code = node('code', endpoint, 'frontdesk-endpoint');
      const copy = node('button', '複製 Endpoint URL', 'button button-outline');
      copy.type = 'button';
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(endpoint);
          status.textContent = '已複製 LIFF Endpoint URL。';
        } catch {
          status.textContent = '請手動複製上方的 Endpoint URL。';
        }
      };
      if(!pendingActivation)login.append(code, copy);
      form.append(login);

      const notifications = node('fieldset', '', 'frontdesk-setup-card frontdesk-notification-card');
      notifications.append(node('legend', '2. 預約通知'));
      const summary = node('p', pendingActivation?'驗證後只會預存通知設定，不會啟用入口或寄送通知。':usingBorrowed
        ? (source.enabled ? '使用 '+source.borrowedSourceName+' 提供的通知官方帳號：'+source.borrowedOaId
          : '原商家提供的共用通知已暫停。未選擇其他來源前，不會改用商家原先的通知。')
        : usingDefault
        ? (source.enabled ? '使用總管理員預設通知：' + (source.defaultOaId || '') + '。櫃檯仍需自行驗證好友。'
          : '預設通知目前未啟用；不會自動改用商家原先的通知。')
        : cfg.enabled === false ? '已停用：此櫃檯入口不開放申請及推播通知。'
        : hasSettings ? '已驗證獨立 Channel ' + cfg.messagingChannelId + '；Token 已加密保存。'
        : '尚未設定櫃檯官方帳號；完成驗證後才能讓人員申請。', 'business-line-summary');
      notifications.append(summary);
      const sourceSelect=node('select');
      sourceSelect.name='notificationSource';
      if(source){
        const label=node('label','櫃檯通知來源');
        const own=node('option','商家自訂');own.value='custom';
        const preset=node('option','總管理員預設（僅通知）');preset.value='default';
        preset.disabled=!source.defaultAvailable && !usingDefault;
        sourceSelect.append(own);
        sourceSelect.append(preset);
        for(const share of source.offeredShares || []){
          const opt=node('option','商家共用：'+share.sourceName+'（'+share.oaId+'）');
          opt.value='borrowed:'+share.sourceTenantId;sourceSelect.append(opt);
        }
        if(usingBorrowed && !Array.from(sourceSelect.options).some(opt=>opt.value===currentSource)){
          const unavailable=node('option','先前的商家共用通知（目前不可用）');
          unavailable.value=currentSource;sourceSelect.append(unavailable);
        }
        sourceSelect.value=currentSource;
        sourceSelect.disabled = source.isMerchantSharedSource === true;
        if (sourceSelect.disabled) notifications.append(node('p','此商家已被選為共用通知來源，不能選用共用通知。'));
        label.append(sourceSelect);notifications.append(label,
          node('small','這個選單只切換通知帳號，不共用登入或人員權限。商家自己的 LINE Login 與通知官方帳號須同屬一個 LINE Provider。'));
        if (!pendingActivation&&!source.defaultAvailable && !sourceSelect.disabled) {
          notifications.append(node('p','總管理員尚未啟用全站預設通知。若要使用總管理員指定的商家入口與通知，請由有此商家櫃檯設定權限的管理員在上方「總管理員指定的共用櫃檯」選用。'));
        }
      }
      const disableLabel = node('label', '', 'business-notification-toggle frontdesk-notification-toggle');
      const disabled = node('input');
      disabled.type = 'checkbox';
      disabled.name = 'notificationDisabled';
      disabled.checked = cfg.enabled === false;
      disableLabel.append(disabled, node('span', '停用櫃檯入口及通知（停止人員申請與使用）'));
      notifications.append(disableLabel);
      const noticeFields = node('div', '', 'business-line-fields');
      const messaging = field('messagingChannelId', '通知用 Messaging API Channel ID',
        'LINE Official Account Manager → 設定 → Messaging API；也可在 LINE Developers → Messaging API Channel → Basic settings 查看。',
        cfg.messagingChannelId || '');
      const token = field('channelAccessToken', '通知用 Channel access token',
        'LINE Developers → Messaging API Channel → Messaging API → Channel access token。既有有效設定可留空保留；更換任一 Channel 或重新啟用時須提供完整 Token。',
        '', cfg.enabled !== false);
      noticeFields.append(messaging.wrap, token.wrap);
      notifications.append(noticeFields);
      const sharingLabel = node('label', '', 'frontdesk-share-toggle');
      const sharedNotificationOnly = node('input');
      sharedNotificationOnly.type = 'checkbox';
      sharedNotificationOnly.name = 'sharedNotificationOnly';
      sharedNotificationOnly.checked = cfg.sharedNotificationOnly === true;
      sharingLabel.append(sharedNotificationOnly, node('span', '允許與其他商家共用此 LINE 官方帳號作為櫃檯通知出口'));
      notifications.append(sharingLabel);
      notifications.append(node('small', '共用模式只允許寄送通知，不接管其他商家的 Webhook；各商家仍須各自完成 Token 驗證、櫃檯人員申請及權限審核。櫃檯 LINE Login 與通知 Messaging API 必須屬於同一 Provider。'));
      const saveButton = node('button', pendingActivation?'驗證並預存櫃檯 LINE 設定':'驗證並儲存櫃檯設定', 'button button-outline frontdesk-primary');
      saveButton.type = 'submit';
      form.append(notifications, saveButton);
      function toggleFields() {
        const channelChanged = channel.input.value.trim() !== (cfg.loginChannelId || '');
        const messagingChanged = messaging.input.value.trim() !== (cfg.messagingChannelId || '');
        const preset=Boolean(source && sourceSelect.value!=='custom');
        noticeFields.hidden=preset;sharingLabel.hidden=preset;
        token.input.required = !preset && !disabled.checked &&
          (cfg.enabled === false || !cfg.messagingChannelId || channelChanged || messagingChanged);
        messaging.input.required = !preset && !disabled.checked;
        if (disabled.checked || preset) token.input.value = '';
      }
      disabled.addEventListener('change', toggleFields);
      sourceSelect.addEventListener('change', toggleFields);
      channel.input.addEventListener('input', toggleFields);
      messaging.input.addEventListener('input', toggleFields);
      toggleFields();
      const markDirty = () => {
        if (busy || pending) return;
        dirty = true;
        syncState.textContent = '有尚未儲存的修改；自動同步不會覆蓋草稿。';
      };
      form.addEventListener('input', markDirty);
      form.addEventListener('change', markDirty);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (pending) {
          if (pending.action === 'platform.frontdesk.settings.save') void save(pending.action, pending.body, saveButton);
          return;
        }
        normalizeLiff();
        toggleFields();
        if (!form.reportValidity()) return;
        const loginChanged = Boolean(cfg.loginChannelId && cfg.loginChannelId !== channel.input.value.trim());
        const liffChanged = Boolean(cfg.liffId && cfg.liffId !== liff.input.value.trim());
        const messagingChanged = Boolean(cfg.messagingChannelId && cfg.messagingChannelId !== messaging.input.value.trim());
        const preset=Boolean(source && sourceSelect.value!=='custom');
        if (!pendingActivation&&((source && sourceSelect.value!==currentSource) || loginChanged || liffChanged || (!preset && messagingChanged))) {
          const warning = source && sourceSelect.value!==currentSource
            ? '切換通知來源不會改變櫃檯人員權限。現有人員須加入新的通知官方帳號並完成驗證；舊通知不會被改寄。確定繼續？'
            : loginChanged
            ? '更換櫃檯登入 Channel 後，舊登入憑證與人員授權將失效；所有人員必須從新入口重新申請與審核。確定繼續？'
            : messagingChanged
              ? '更換通知 Channel 後，既有櫃檯人員須重新向新官方帳號完成驗證及管理員審核，未送達的舊通知不會自動轉寄。確定繼續？'
              : '修改櫃檯 LIFF ID 後，請確認 LINE Developers 中的新入口已設定正確的 Endpoint URL。確定繼續？';
          if (!window.confirm(warning)) return;
        }
        void save('platform.frontdesk.settings.save', {
          expectedVersion: data.version,
          settings: {
            loginChannelId: channel.input.value.trim(),
            liffId: liff.input.value.trim(),
            messagingChannelId: messaging.input.value.trim(),
            enabled: !disabled.checked,
            ...(source ? (sourceSelect.value.startsWith('borrowed:')
              ?{notificationSource:'borrowed',sourceTenantId:sourceSelect.value.slice('borrowed:'.length)||null}
              :{notificationSource:sourceSelect.value}) : {}),
            sharedNotificationOnly: sharedNotificationOnly.checked
          },
          channelAccessToken: preset ? '' : token.input.value.trim()
        }, saveButton);
      });
      if(canEditLine)content.append(form);
      if(pendingActivation&&cfg.hasPendingLine===true){
        const box=node('div','','frontdesk-form-actions');
        const discard=node('button','撤回預存 LINE 設定','button button-outline');
        const cancel=node('button','保留預存設定','button button-outline');
        discard.type=cancel.type='button';
        cancel.hidden=true;
        const reset=()=>{
          cancel.hidden=true;
          discard.textContent='撤回預存 LINE 設定';
          status.textContent='已保留原預存設定。';
        };
        cancel.addEventListener('click',reset);
        discard.addEventListener('click',()=>{
          if(busy)return;
          if(pending){
            if(pending.action==='platform.frontdesk.settings.discard')void save(pending.action,pending.body,discard);
            return;
          }
          if(cancel.hidden){
            cancel.hidden=false;
            discard.textContent='確認撤回預存 LINE 設定';
            status.textContent='只撤回預存的 LINE 設定，不更改現行通知、抬頭或其他設定。';
            return;
          }
          void save('platform.frontdesk.settings.discard',{expectedVersion:data.version},discard);
        });
        box.append(discard,cancel);
        content.append(box);
      }
      if(source?.canShare===true || source?.outgoingShares?.length){
        const shareForm=node('form','','frontdesk-setup-card frontdesk-share-form');
        shareForm.append(node('h3','分享本商家的自訂櫃檯通知'),
          node('p','只授權指定商家選用此官方帳號寄送通知，不分享 Token、登入、櫃檯人員權限或預約資料。對方仍須自行選用，且同屬一個 LINE Provider。'));
        if(source.canShare===true){
          const label=node('label','要授權的商家代碼'),target=node('input');
          target.name='recipientSlug';target.required=true;target.maxLength=40;
          target.pattern='[a-z][a-z0-9]*(?:-[a-z0-9]+)*';target.autocomplete='off';
          label.append(target);shareForm.append(label);
          const grant=node('button','授權此商家使用通知','button button-outline');grant.type='submit';
          shareForm.append(grant);
          shareForm.addEventListener('submit',event=>{
            event.preventDefault();
            if(pending){if(pending.action==='platform.frontdesk.notification-share.save')void save(pending.action,pending.body,grant);return;}
            if(dirty){status.textContent='請先儲存或捨棄尚未儲存的櫃檯設定。';return;}
            if(!shareForm.reportValidity()||!window.confirm('確定允許這家商家選用本商家的通知官方帳號？'))return;
            void save('platform.frontdesk.notification-share.save',{recipientSlug:target.value.trim(),active:true},grant);
          });
        }
        for(const recipient of source.outgoingShares || []){
          const row=node('div','','form-actions');
          row.append(node('span',recipient.recipientSlug));
          const revoke=node('button','撤銷共用','button button-outline');revoke.type='button';
          row.append(revoke);shareForm.append(row);
          revoke.addEventListener('click',()=>{
            if(pending){if(pending.action==='platform.frontdesk.notification-share.save')void save(pending.action,pending.body,revoke);return;}
            if(dirty){status.textContent='請先儲存或捨棄尚未儲存的櫃檯設定。';return;}
            if(window.confirm('撤銷後對方不再能使用此通知，確定撤銷？'))
              void save('platform.frontdesk.notification-share.save',{recipientSlug:recipient.recipientSlug,active:false},revoke);
          });
        }
        content.append(shareForm);
      }

      // Start and duration use separate grids; the start window remains
      // anchored to the original booking and cannot be configured here.
      const cadenceApi = window.FrontdeskConflictCadence;
      const currentCadence = cadenceApi.effective(cfg);
      const preferences = node('form', '', 'frontdesk-preferences-form frontdesk-setup-card');
      const preferenceTitle = node('h3', '3. 櫃檯抬頭、導向網址與衝突預約');
      const pageTitle = field('pageTitle', '櫃檯頁面抬頭', '留空則顯示商家名稱＋「櫃檯」，不改動管理端抬頭。', cfg.pageTitle || '', false);
      pageTitle.input.maxLength = 60;
      pageTitle.input.placeholder = '例如：門市預約櫃檯';
      const pendingRedirect = field('pendingRedirectUrl', '未核准時導向網址',
        '填寫 HTTPS 網址。送審後尚未核准的人員會前往這個頁面；留空則停在待審畫面。', cfg.pendingRedirectUrl || '', false);
      pendingRedirect.input.type = 'url';
      pendingRedirect.input.maxLength = 2048;
      pendingRedirect.input.placeholder = 'https://';
      const cadenceGroup = node('fieldset', '', 'frontdesk-setup-card');
      cadenceGroup.append(node('legend', '衝突預約時間'),
        node('p', '只影響拒絕原預約並登記衝突預約。開始時間仍須在原預約範圍內；原結束時間若落在刻度上也可選。'),
        node('p', '例如服務時長設為 30～90 分鐘、每次加 2 分鐘，櫃檯可選 30、32、34 分鐘，直到 90 分鐘。'));
      const cadenceInputs = {};
      for (const [key, label, maximum] of [
        ['startStep', '開始時間間隔（分鐘）', 120],
        ['durationMin', '最短服務時長（分鐘）', 1439],
        ['durationMax', '最長服務時長（分鐘）', 1439],
        ['durationStep', '服務時長每次增加（分鐘）', 1439]
      ]) {
        const input = field(key, label, '', String(currentCadence[key]), true);
        input.input.type = 'number';
        input.input.min = '1';
        input.input.max = String(maximum);
        input.input.step = '1';
        input.input.inputMode = 'numeric';
        cadenceInputs[key] = input.input;
        cadenceGroup.append(input.wrap);
      }
      const savePreferences = node('button', '儲存櫃檯抬頭與衝突時間', 'button button-outline frontdesk-primary');
      savePreferences.type = 'submit';
      preferences.append(preferenceTitle, pageTitle.wrap, pendingRedirect.wrap, cadenceGroup, savePreferences);
      preferences.addEventListener('input', markDirty);
      preferences.addEventListener('submit', event => {
        event.preventDefault();
        if (pending) {
          if (pending.action === 'platform.frontdesk.preferences.save') void save(pending.action, pending.body, savePreferences);
          return;
        }
        if (!preferences.reportValidity()) return;
        const conflictCadence = Object.fromEntries(Object.entries(cadenceInputs)
          .map(([key, input]) => [key, input.valueAsNumber]));
        if (!cadenceApi.valid(conflictCadence)) {
          status.textContent = '最長服務時長不得短於最短服務時長，請檢查衝突預約設定。';
          cadenceInputs.durationMax.focus();
          return;
        }
        const changed = Object.keys(conflictCadence).some(key => conflictCadence[key] !== currentCadence[key]);
        void save('platform.frontdesk.preferences.save', {
          expectedVersion: data.version,
          preferences: { pageTitle: pageTitle.input.value.trim(),
            ...(pendingRedirect.input.value.trim()!==(cfg.pendingRedirectUrl||'')?{pendingRedirectUrl:pendingRedirect.input.value.trim()}:{}),
            ...(changed ? { conflictCadence } : {}) }
        }, savePreferences);
      });
      content.append(preferences);

      // Only expose the editor after the authenticated database response advertises
      // the new policy contract. Older deployments continue using fixed reasons.
      if (hasRejectionSettings) {
        const settings = node('form', '', 'frontdesk-setup-card frontdesk-rejection-settings');
        settings.dataset.frontdeskRejectionSettings = 'true';
        const intro = node('header', '', 'frontdesk-rejection-intro');
        intro.append(node('p', '預約審核 · 規則管理', 'frontdesk-rejection-kicker'),
          node('h3', '拒絕原因設定'),
          node('p', '新預約與修改預約各有獨立的拒絕原因。請先選擇下方分類，再編輯櫃檯端選項與會員端說明；兩類設定會一起儲存。'));
        const categoryTabs = node('div', '', 'frontdesk-reason-tabs');
        categoryTabs.setAttribute('role', 'tablist');
        categoryTabs.setAttribute('aria-label', '拒絕原因類別');
        const ordinarySection = node('section', '', 'frontdesk-rejection-category');
        ordinarySection.id = 'frontdesk-ordinary-reasons';
        ordinarySection.dataset.frontdeskReasonCategory = 'ordinary';
        ordinarySection.setAttribute('role', 'tabpanel');
        ordinarySection.setAttribute('aria-labelledby', 'frontdesk-reason-tab-ordinary');
        const categoryButtons = new Map();
        for (const [key, label, target] of [
          ['ordinary', '拒絕預約原因', ordinarySection.id],
          ['modification', '拒絕修改原因', 'frontdesk-modification-reasons']
        ]) {
          const tab = node('button', label, 'frontdesk-reason-tab');
          tab.type = 'button';
          tab.id = 'frontdesk-reason-tab-' + key;
          tab.setAttribute('role', 'tab');
          tab.setAttribute('aria-controls', target);
          tab.addEventListener('click', () => showCategory(key));
          tab.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'ordinary' : event.key === 'End' ? 'modification' :
              key === 'ordinary' ? 'modification' : 'ordinary';
            const targetTab = categoryButtons.get(next);
            targetTab.focus();
            targetTab.click();
          });
          categoryButtons.set(key, tab);
          categoryTabs.append(tab);
        }
        const showCategory = key => {
          selectedReasonCategory = key;
          const ordinary = key === 'ordinary';
          ordinarySection.hidden = !ordinary;
          modificationSection.hidden = ordinary;
          for (const [name, tab] of categoryButtons) {
            const selected = name === key;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
          }
        };
        settings.append(intro, categoryTabs);
        const title = field('rejectionDropdownTitle', '櫃檯端下拉式選單標題', '此標題顯示於櫃檯拒絕預約視窗；留空使用「請選擇拒絕原因」。', cfg.rejectionSettings.dropdownTitle || '', false);
        title.input.maxLength = 60;
        title.wrap.classList.add('frontdesk-rejection-dropdown-title');
        ordinarySection.append(title.wrap);
        const rows = node('div', '', 'frontdesk-rejection-list');
        const rulesHeading = node('div', '', 'frontdesk-rejection-list-heading');
        rulesHeading.append(node('h4', '拒絕預約原因清單'), node('p', '僅供拒絕新預約使用。儲存後移除的原因不再供選擇，歷史預約紀錄不受影響。'));
        ordinarySection.append(rulesHeading);
        const draft = cfg.rejectionSettings.reasons.map(reason => ({...reason,enabled:true}));
        const modPolicy = cfg.rejectionSettings.modification || {dropdownTitle:'請選擇拒絕修改原因',reasons:[]};
        const modDraft = (modPolicy.reasons || []).map(reason => ({...reason,enabled:true}));
        const modTitle = field('modificationDropdownTitle', '修改預約下拉選單標題',
          '只顯示於「拒絕修改預約」視窗，與新預約拒絕原因分開。', modPolicy.dropdownTitle || '', false);
        modTitle.input.maxLength = 60;
        const add = node('button', '新增拒絕原因', 'button button-outline');
        add.type = 'button';
        const saveSettings = node('button', '儲存兩類拒絕原因設定', 'button button-outline frontdesk-primary');
        saveSettings.type = 'submit';
        const rerender = () => {
          rows.replaceChildren();
          draft.forEach((reason, index) => {
            const card = node('fieldset', '', 'frontdesk-setup-card frontdesk-rejection-rule');
            card.append(node('legend', '拒絕原因 ' + (index + 1)));
            const label = field('rejection-label-' + reason.id, '櫃檯端選項名稱', '此名稱供櫃檯人員選擇。', reason.label);
            const descriptionLabel = node('label', '用戶端拒絕原因說明');
            const description = node('textarea');
            description.rows = 3; description.required = true; description.maxLength = 400;
            description.value = reason.memberDescription;
            description.name = 'rejectionDescription-' + reason.id;
            descriptionLabel.append(description);
            const preview = node('div', '', 'frontdesk-rejection-preview');
            preview.append(node('strong', '會員端顯示預覽'));
            const previewText = node('p');
            const refreshPreview = () => {
              previewText.textContent = reason.hasVacationTechnicians === true
                ? '目前預約時間：{預約日期} {開始時間}，{勾選的技師} 技師休假。'
                : (String(reason.memberDescription || '').trim() || '請填寫會員端拒絕原因說明。');
            };
            refreshPreview();
            preview.append(previewText);
            const check = (caption, key) => {
              const wrap = node('label', '', 'business-notification-toggle');
              const input = node('input');
              input.type = 'checkbox'; input.checked = reason[key];
              input.addEventListener('change', () => {
                reason[key] = input.checked;
                if (key === 'hasVacationTechnicians') refreshPreview();
                markDirty();
              });
              wrap.append(input, node('span', caption));
              return wrap;
            };
            label.input.addEventListener('input', () => { reason.label = label.input.value; });
            description.addEventListener('input', () => {
              reason.memberDescription = description.value;
              refreshPreview();
            });
            card.append(label.wrap, descriptionLabel, preview);
            const toggles = node('div', '', 'frontdesk-rejection-toggles');
            toggles.append(check('需要設定衝突時間並登記現場預約', 'requiresConflictTime'),
              check('有休假技師（櫃檯端可勾選已設定的技師）', 'hasVacationTechnicians'));
            card.append(toggles);
            card.append(node('small', '勾選「有休假技師」後，會員端說明會自動改為「目前預約時間：日期 時間，勾選技師 技師休假。」；原本填寫的說明保留，但不會附加於休假訊息。櫃檯端僅可勾選本筆預約已指派、且非活動專屬技師的人員。'));
            const controls = node('div', '', 'frontdesk-rejection-order');
            for (const [direction, caption] of [[-1, '上移'], [1, '下移']]) {
              const move = node('button', caption, 'button button-outline');
              move.type = 'button';
              move.setAttribute('aria-label', '原因 ' + (index + 1) + ' ' + caption);
              move.hidden = index + direction < 0 || index + direction >= draft.length;
              move.onclick = () => {
                if (busy || pending || move.hidden) return;
                [draft[index], draft[index + direction]] = [draft[index + direction], draft[index]];
                markDirty(); rerender();
              };
              controls.append(move);
            }
            const remove = node('button', '移除原因', 'button button-outline frontdesk-rejection-remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', '移除原因 ' + (index + 1) + '：' + (reason.label || '未命名'));
            remove.disabled = false;
            remove.onclick = () => {
              if (busy || pending) return;
              if (!window.confirm('確定移除拒絕原因「' + (reason.label || '未命名') + '」？\n此操作儲存後才生效，歷史預約說明不受影響。')) return;
              draft.splice(index, 1);
              markDirty(); rerender();
            };
            controls.append(remove);
            card.append(controls);
            rows.append(card);
          });
          add.hidden = draft.length >= 30;
          if (!draft.length) rows.append(node('p', '目前沒有拒絕原因。可以按「新增拒絕原因」建立，或直接儲存空清單；櫃檯端不會有可選擇的拒絕原因。'));

        };
        add.onclick = () => {
          if (busy || pending || draft.length >= 30) return;
          draft.push({id:'custom_' + crypto.randomUUID(), label:'', memberDescription:'', enabled:true, requiresConflictTime:false, hasVacationTechnicians:false});
          markDirty(); rerender();
          rows.lastElementChild?.querySelector('input')?.focus();
        };
        settings.addEventListener('input', markDirty);
        settings.addEventListener('change', markDirty);
        settings.addEventListener('submit', event => {
          event.preventDefault();
          if (pending) {
            if (pending.action === 'platform.frontdesk.rejection-settings.save') void save(pending.action, pending.body, saveSettings);
            return;
          }
          if (!settings.reportValidity()) return;
          void save('platform.frontdesk.rejection-settings.save', {
            expectedVersion: data.version,
            rejectionSettings: {dropdownTitle: title.input.value.trim(), reasons: draft.map(reason => ({
              id:reason.id,label:reason.label.trim(),memberDescription:reason.memberDescription.trim(),
              enabled:true,requiresConflictTime:reason.requiresConflictTime,
              hasVacationTechnicians:reason.hasVacationTechnicians===true
            })), modification: {dropdownTitle:modTitle.input.value.trim(),reasons:modDraft.map(reason=>({
              id:reason.id,label:reason.label.trim(),memberDescription:reason.memberDescription.trim(),
              enabled:true,requiresConflictTime:reason.requiresConflictTime,
              hasVacationTechnicians:reason.hasVacationTechnicians===true
            }))}}
          }, saveSettings);
        });
        rerender();
        // Modification rejection reasons are a separate tenant policy. Edits
        // save atomically with ordinary reasons under the existing version gate.
        const modificationSection = node('section', '', 'frontdesk-rejection-category frontdesk-modification-rejection-settings');
        modificationSection.id = 'frontdesk-modification-reasons';
        modificationSection.dataset.frontdeskModificationRejection = 'true';
        modificationSection.dataset.frontdeskReasonCategory = 'modification';
        modificationSection.setAttribute('role', 'tabpanel');
        modificationSection.setAttribute('aria-labelledby', 'frontdesk-reason-tab-modification');
        modificationSection.append(node('h4', '拒絕修改原因'),
          node('p', '會員修改既有預約後，櫃檯拒絕時只會顯示下方原因；新預約繼續使用上方原有清單。'),
          modTitle.wrap);
        const modRows = node('div', '', 'frontdesk-rejection-list');
        const addModification = node('button', '新增拒絕修改原因', 'button button-outline');
        addModification.type = 'button';
        const rerenderModification = () => {
          modRows.replaceChildren();
          modDraft.forEach((reason,index)=>{
            const card=node('fieldset','','frontdesk-setup-card frontdesk-rejection-rule');
            card.append(node('legend','拒絕修改原因 '+(index+1)));
            const label=field('modification-label-'+reason.id,'櫃檯端選項名稱',
              '僅用於修改預約待審核。',reason.label);
            const descriptionLabel=node('label','用戶端拒絕修改說明');
            const description=node('textarea');description.rows=3;description.required=true;
            description.maxLength=400;description.value=reason.memberDescription;
            descriptionLabel.append(description);
            label.input.addEventListener('input',()=>{reason.label=label.input.value;});
            description.addEventListener('input',()=>{reason.memberDescription=description.value;});
            card.append(label.wrap,descriptionLabel);
            const toggles=node('div','','frontdesk-rejection-toggles');
            for(const [caption,key] of [
              ['需要設定衝突時間並登記現場預約','requiresConflictTime'],
              ['有休假技師（從本筆已預約技師中勾選）','hasVacationTechnicians']
            ]){
              const wrap=node('label','','business-notification-toggle');
              const check=node('input');check.type='checkbox';check.checked=reason[key]===true;
              check.addEventListener('change',()=>{reason[key]=check.checked;markDirty();});
              wrap.append(check,node('span',caption));toggles.append(wrap);
            }
            card.append(toggles);
            const remove=node('button','移除修改原因','button button-outline frontdesk-rejection-remove');
            remove.type='button';remove.onclick=()=>{
              if(busy||pending)return;
              if(!window.confirm('確定移除這項拒絕修改原因？儲存後生效，歷史紀錄不變。'))return;
              modDraft.splice(index,1);markDirty();rerenderModification();
            };
            card.append(remove);modRows.append(card);
          });
          addModification.hidden=modDraft.length>=30;
          if(!modDraft.length)modRows.append(node('p','目前沒有修改預約拒絕原因。新增後才會出現在櫃檯端。'));
        };
        addModification.onclick=()=>{
          if(busy||pending||modDraft.length>=30)return;
          modDraft.push({id:'custom_'+crypto.randomUUID(),label:'',memberDescription:'',
            enabled:true,requiresConflictTime:false,hasVacationTechnicians:false});
          markDirty();rerenderModification();
          modRows.lastElementChild?.querySelector('input')?.focus();
        };
        rerenderModification();
        modificationSection.append(modRows,addModification);
        const actions = node('div', '', 'frontdesk-rejection-actions');
        actions.append(saveSettings);
        ordinarySection.append(rows, add);
        settings.append(ordinarySection, modificationSection, actions);
        // Both drafts stay mounted when switching; invalid fields reveal their
        // category so the admin can correct them without losing either draft.
        settings.addEventListener('invalid', event => {
          if (ordinarySection.contains(event.target)) showCategory('ordinary');
          else if (modificationSection.contains(event.target)) showCategory('modification');
        }, true);
        showCategory(selectedReasonCategory);
        rejectionPanel.append(settings);
      }

      const approvals = node('section', '', 'frontdesk-approvals');
      const heading = node('div', '', 'frontdesk-staff-heading');
      heading.append(node('h3', '櫃檯人員申請與權限'),
        node('p', '快速查看人員審核、預約權限和 LINE 通知狀態；修改權限後統一儲存。'));
      approvals.append(heading);
      // Retain the original staff order within each status group so existing
      // batch edits and keyboard navigation remain predictable.
      const people = [...(data.staff || [])].sort((a, b) =>
        (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0));
      const notificationState = person => person.status !== 'approved' || cfg.enabled === false || person.notificationVerified === false
        ? 'unavailable' : person.receiveNotifications === false ? 'paused' : 'enabled';
      const counts = {
        pending: people.filter(person => person.status === 'pending').length,
        enabled: people.filter(person => notificationState(person) === 'enabled').length,
        paused: people.filter(person => notificationState(person) === 'paused').length
      };
      const metrics = node('div', '', 'frontdesk-staff-metrics');
      metrics.setAttribute('role', 'region');
      metrics.setAttribute('aria-label', '櫃檯人員統計');
      metrics.setAttribute('aria-describedby', 'frontdeskStaffMetricsHint');
      metrics.tabIndex = 0;
      const metricsHint = node('p', '左右滑動可查看其他櫃檯人員統計。', 'frontdesk-staff-metrics-hint');
      metricsHint.id = 'frontdeskStaffMetricsHint';
      for (const [key, label, amount] of [
        ['total', '申請總數', people.length], ['pending', '待審核', counts.pending],
        ['enabled', '通知開啟', counts.enabled], ['paused', '通知暫停', counts.paused]
      ]) {
        const metric = node('div', '', 'frontdesk-staff-metric');
        metric.dataset.state = key;
        metric.append(node('strong', String(amount)), node('span', label));
        metrics.append(metric);
      }
      approvals.append(metrics, metricsHint);
      approvals.append(node('p', '通知狀態依目前已儲存的設定顯示；未核准或商家櫃檯停用時不會推播。是否允許本人開關通知，與預約審核權限分開設定。', 'frontdesk-staff-help'));
      if (!people.length) approvals.append(node('p', '目前沒有申請。櫃檯人員請透過商家專屬 frontdesk 頁面提出申請。'));
      const staffRows = [];
      const changes = () => staffRows.flatMap(({person,state,mode,allowToggle,viewInputs}) => {
        const statusValue = state.value;
        const pendingUnchosen = person.status === 'pending' && !statusValue;
        const changedViews = mode.value === 'review' && viewInputs.some(input => input.checked !== person[input.name]);
        if ((pendingUnchosen || statusValue === person.status) && mode.value === (person.permissionMode || 'notify_only') &&
          allowToggle.checked === (person.allowNotificationToggle === true) && !changedViews) return [];
        return [{staffId:person.id,expectedVersion:person.version,status:statusValue,
          permissionMode:mode.value,allowNotificationToggle:allowToggle.checked,
          ...(changedViews ? Object.fromEntries(viewInputs.map(input => [input.name,input.checked])) : {})}];
      });
      const saveAll = node('button', '儲存所有人員權限', 'button frontdesk-primary frontdesk-staff-save-all');
      saveAll.type = 'button';
      const staffSummary = node('p', '', 'frontdesk-staff-draft-summary');
      staffSummary.setAttribute('aria-live', 'polite');
      function updateStaffDraft() {
        const count = changes().length;
        staffSummary.textContent = count ? '尚有 ' + count + ' 位人員的修改待儲存。' : '目前沒有未儲存的人員權限修改。';
        saveAll.dataset.hasChanges = String(count > 0);
        saveAll.disabled = !count || busy || Boolean(pending);
      }
      const cards = node('div', '', 'frontdesk-staff-list');
      let searchInput = null, filterSelect = null, filterResult = null;
      function applyStaffFilter() {
        const query = (searchInput?.value || '').trim().toLocaleLowerCase();
        const filter = filterSelect?.value || 'all';
        let visibleCount = 0;
        for (const {person,row} of staffRows) {
          const matchesName = String(person.displayName || '櫃檯人員').toLocaleLowerCase().includes(query);
          const matchesState = filter === 'all' ||
            (filter === 'pending' && person.status === 'pending') ||
            (filter === 'unavailable' && notificationState(person) === 'unavailable') ||
            notificationState(person) === filter;
          row.hidden = !(matchesName && matchesState);
          if (!row.hidden) visibleCount++;
        }
        if (filterResult) filterResult.textContent = '顯示 ' + visibleCount + ' / ' + people.length + ' 位人員' +
          (visibleCount === 0 ? '，沒有符合搜尋或篩選條件的人員。' : '。');
      }
      if (people.length) {
        const toolbar = node('div', '', 'frontdesk-staff-toolbar');
        const searchLabel = node('label', '搜尋櫃檯人員');
        searchInput = node('input');
        searchInput.type = 'search';
        searchInput.name = 'staffSearch';
        searchInput.value = staffSearch;
        searchInput.placeholder = '輸入櫃檯人員名稱';
        searchInput.autocomplete = 'off';
        searchLabel.append(searchInput);
        const filterLabel = node('label', '依狀態篩選');
        filterSelect = node('select');
        filterSelect.name = 'staffFilter';
        for (const [value, label] of [
          ['all', '全部人員'], ['pending', '待審核'], ['enabled', '通知開啟'],
          ['paused', '通知暫停'], ['unavailable', '無法接收通知']
        ]) {
          const option = node('option', label);
          option.value = value;
          filterSelect.append(option);
        }
        filterSelect.value = staffFilter;
        filterLabel.append(filterSelect);
        filterResult = node('p', '', 'frontdesk-staff-filter-result');
        filterResult.setAttribute('role', 'status');
        toolbar.append(searchLabel, filterLabel, filterResult);
        searchInput.addEventListener('input', applyStaffFilter);
        filterSelect.addEventListener('change', applyStaffFilter);
        approvals.append(toolbar);
      }
      for (const person of people) {
        const row = node('article', '', 'frontdesk-person');
        const current = {pending:'待審核',approved:'已核准',rejected:'申請未通過',suspended:'已停用'}[person.status] || person.status;
        const noticeState = notificationState(person);
        row.dataset.notificationState = noticeState;
        row.dataset.staffStatus = person.status;
        const rowHeading = node('div', '', 'frontdesk-person-heading');
        const personName = node('h4', person.displayName || '櫃檯人員');
        const approvalBadge = node('span', current, 'frontdesk-person-status');
        approvalBadge.dataset.state = person.status;
        const notificationBadge = node('span', {
          enabled: 'LINE 通知：已開啟', paused: 'LINE 通知：已暫停',
          unavailable: 'LINE 通知：無法接收'
        }[noticeState], 'frontdesk-notification-badge');
        notificationBadge.dataset.state = noticeState;
        const nameAndState = node('div', '', 'frontdesk-person-identity');
        nameAndState.append(personName, approvalBadge);
        rowHeading.append(nameAndState, notificationBadge);
        row.append(rowHeading);
        const noticeDetails = person.status !== 'approved'
          ? '目前尚未核准使用（個人通知偏好：' + (person.receiveNotifications === false ? '關閉' : '開啟') + '）。'
          : cfg.enabled === false
            ? '商家櫃檯已停用，無法推播（個人通知偏好：' + (person.receiveNotifications === false ? '關閉' : '開啟') + '）。'
            : person.receiveNotifications === false
              ? '本人已暫停接收；重新開啟後僅接收之後的新通知。'
              : '目前設定為接收；實際推播仍需符合商家 LINE 通知設定。';
        row.append(node('p', noticeDetails, 'frontdesk-notification-detail'));
        const states = node('label', '審核狀態'), state = node('select');
        state.name = 'staffStatus';
        for (const [value, text] of [['approved','核准'],['rejected','拒絕申請'],['suspended','停用']]) {
          const option = node('option', text);
          option.value = value;
          state.append(option);
        }
        if (person.status === 'pending') {
          const placeholder = node('option', '請選擇審核結果');
          placeholder.value = '';
          state.prepend(placeholder);
        }
        state.value = person.status === 'pending' ? '' : person.status;
        states.append(state);
        const modes = node('label', '預約權限'), mode = node('select');
        mode.name = 'permissionMode';
        for (const [value, text] of [['notify_only','僅接收預約訊息'],['review','接收通知，並可確認／拒絕預約']]) {
          const option = node('option', text);
          option.value = value;
          mode.append(option);
        }
        mode.value = person.permissionMode || 'notify_only';
        modes.append(mode);
        const notificationPermission = node('label', '', 'frontdesk-staff-notification-permission');
        const allowToggle = node('input');
        allowToggle.type = 'checkbox';
        allowToggle.name = 'allowNotificationToggle';
        allowToggle.checked = person.allowNotificationToggle === true;
        notificationPermission.append(allowToggle, node('span', '允許此人員自行開關 LINE 預約通知'));
        notificationPermission.append(node('small', '只授權本人控制通知，不會直接開啟通知或更動預約審核權限。'));
        const controls = node('div', '', 'business-line-fields');
        controls.append(states, modes, notificationPermission);
        const viewFields = [
          ['allowConfirmedBookings','已確認預約','查看已成立的預約；其他操作仍依原有權限。'],
          ['allowModificationReview','待審核修改','查看及處理用戶提出的改約申請。'],
        ];
        const viewInputs = [];
        if (viewFields.every(([key]) => typeof person[key] === 'boolean')) {
          const views = node('fieldset', '', 'frontdesk-staff-booking-views');
          const supportsEditing = typeof person.allowBookingEdit === 'boolean';
          if (supportsEditing) viewFields.push(['allowBookingEdit','修改預約','可直接更改有權查看的預約。關閉仍可依分頁權限確認或拒絕申請。']);
          views.append(node('legend', supportsEditing ? '預約分頁與操作權限' : '可使用的預約分頁'));
          views.append(node('p', supportsEditing ? '分頁決定可查看的預約。是否能直接修改，請另行勾選。' :
            '待確認不受這兩項設定影響。只勾選這位櫃檯人員需要的分頁。', 'frontdesk-booking-views-note'));
          for (const [key, caption, help] of viewFields) {
            const label = node('label');
            const input = node('input');
            input.type = 'checkbox';
            input.name = key;
            input.checked = person[key];
            input.setAttribute('aria-label',caption);
            input.setAttribute('aria-description',help);
            const description = node('span', '', 'frontdesk-booking-view-description');
            description.append(node('strong',caption),node('small',help));
            label.append(input,description);
            views.append(label);
            viewInputs.push(input);
          }
          views.append(node('small', '關閉分頁後也會隱藏該分頁的操作，仍可審核待確認的新預約。'));
          const showReviewViews = () => { views.hidden = mode.value !== 'review'; };
          mode.addEventListener('change', showReviewViews);
          showReviewViews();
          controls.append(views);
        }
        row.append(controls);
        staffRows.push({person,row,state,mode,allowToggle,viewInputs});
        const remove = node('button', '移除帳號', 'button button-outline frontdesk-remove-staff');
        remove.type = 'button';
        remove.setAttribute('aria-label', '移除 ' + (person.displayName || '此櫃檯人員') + ' 的櫃檯帳號');
        remove.onclick = () => {
          if (busy || (pending && pending.action !== 'platform.frontdesk.staff.delete')) return;
          if (!pending && changes().length) {
            status.textContent = '請先儲存或捨棄其他人員的修改，再移除帳號。';
            return;
          }
          // Keep the original requestId for any uncertain destructive retry.
          if (!pending && !window.confirm('確定永久移除「' + (person.displayName || '此櫃檯人員') + '」的櫃檯資格、申請資料及通知紀錄？此動作無法復原；如需使用，必須重新提出申請並經管理員核准。')) return;
          void save('platform.frontdesk.staff.delete', {staffId:person.id,expectedVersion:person.version}, remove);
        };
        row.append(remove);
        row.addEventListener('change', () => {
          if (busy || pending) return;
          dirty = true;
          updateStaffDraft();
          syncState.textContent = '人員權限尚未儲存；自動同步不會覆蓋草稿。';
        });
        cards.append(row);
      }
      approvals.append(cards);
      applyStaffFilter();
      saveAll.addEventListener('click', () => {
        if (busy || (pending && pending.action !== 'platform.frontdesk.staff.batch')) return;
        if (pending) {
          void save('platform.frontdesk.staff.batch', {}, saveAll);
          return;
        }
        const updates = changes();
        if (!updates.length) return;
        const missingReview = updates.find(item => !item.status);
        if (missingReview) {
          status.textContent = '請先為要修改的待審核人員選擇審核結果。';
          staffRows.find(row => row.person.id === missingReview.staffId)?.state.focus();
          return;
        }
        void save('platform.frontdesk.staff.batch', {expectedVersion:data.version,updates}, saveAll);
      });
      if (people.length) {
        const footer = node('div', '', 'frontdesk-staff-footer');
        footer.append(staffSummary, saveAll);
        approvals.append(footer);
      }
      staffPanel.append(approvals);
      updateStaffDraft();
      lock();
    }
    async function load({ force = false, background = false } = {}) {
      if (busy || pending || !alive()) return;
      if (loading) {
        if (force) manualRefreshQueued = true;
        return;
      }
      if (dirty && !force) {
        if (!background) syncState.textContent = '偵測到資料同步需求；請先儲存草稿，或使用「重新整理」捨棄修改。';
        return;
      }
      loading = true;
      const readMutationEpoch = mutationEpoch;
      // Background reconciliation must never lock editable controls or show
      // a new loading state every 15 seconds.
      if (!background) {
        busy = true;
        lock();
        status.textContent = '正在確認最新櫃檯設定…';
      }
      try {
        const result = await request('platform.frontdesk.get');
        if (!alive() || readMutationEpoch !== mutationEpoch ||
            (background && (busy || pending))) return;
        const next = JSON.stringify([result.version, result.frontdesk, result.staff, result.notificationSource, result.pendingActivation]);
        const changed = force || next !== snapshot;
        if (changed) {
          const focusedEditor = details.contains(document.activeElement) &&
            document.activeElement.matches('input, textarea, select, [contenteditable="true"]');
          if (background && (dirty || focusedEditor)) {
            syncState.textContent = '已有較新資料；目前編輯或搜尋不會被覆蓋。請按「重新整理」更新。';
            return;
          }
          data = result;
          snapshot = next;
          dirty = false;
          render();
          status.textContent = result.pendingActivation?'已載入預存櫃檯設定。':'已同步最新櫃檯設定與人員申請。';
        } else if (!background) {
          status.textContent = '櫃檯設定已同步。';
        }
        if (!background || changed) {
          syncState.textContent = '最後確認：' + new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
        }
      } catch (error) {
        if (alive() && readMutationEpoch === mutationEpoch) {
          if (background) {
            syncState.textContent = '背景同步未完成；目前顯示的設定不受影響，可手動重新整理。';
          } else {
            status.textContent = error.message || '暫時無法取得櫃檯設定。';
            syncState.textContent = '同步失敗；目前顯示的資料可能已過期。';
          }
        }
      } finally {
        loading = false;
        if (!background) {
          busy = false;
          if (alive()) lock();
        }
        if (manualRefreshQueued && alive()) {
          manualRefreshQueued = false;
          void load({ force: true });
        }
      }
    }
    reload.onclick = () => {
      if (dirty && !window.confirm('確定捨棄尚未儲存的修改並載入目前最新版本？')) return;
      dirty = false;
      void load({ force: true });
      if (historyKeys.has(selectedTab)) void loadHistory();
    };
    details.addEventListener('toggle', () => { if (details.open) void load(); });
    const loadWhenVisible = () => visible() ? load({ background: true }) : undefined;
    const refreshVisible = () => Promise.all([
      loadWhenVisible(),
      historyKeys.has(selectedTab) ? loadHistory({ background: true }) : Promise.resolve()
    ]);
    const onRefresh = event => {
      if (!event.detail?.business || event.detail.business === business) void refreshVisible();
    };
    const onBroadcast = event => {
      if (event.data?.business === business) void refreshVisible();
    };
    window.addEventListener('frontdesk:refresh', onRefresh);
    channel?.addEventListener('message', onBroadcast);
    active.set(root, {
      business,
      load: refreshVisible,
      dispose() {
        window.removeEventListener('frontdesk:refresh', onRefresh);
        channel?.removeEventListener('message', onBroadcast);
        channel?.close();
      }
    });
  }
  function clear(root) {
    if (!root) return;
    active.get(root)?.dispose();
    active.delete(root);
    mounted.delete(root);
    root.querySelector('[data-frontdesk-settings]')?.remove();
  }
  function refresh({ business } = {}) {
    const entries = [...active.values()].filter(entry => !business || entry.business === business);
    return Promise.all(entries.map(entry => entry.load()));
  }
  window.FrontdeskSettings = Object.freeze({ mount, clear, refresh });
})();
