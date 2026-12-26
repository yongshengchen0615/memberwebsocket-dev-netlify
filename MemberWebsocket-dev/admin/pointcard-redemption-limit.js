(() => {
  'use strict';

  const state = { config: null, idToken: '', updatedAt: '', savedLimit: null, saving: false, loading: null, pendingActivation: false, draftConflict: false };

  function featureGranted() {
    return window.NativeAdminWorkbench
      ? window.BusinessWorkspace?.canConfigure?.('points')===true
      : window.BusinessWorkspace?.allows?.('points')!==false
        && window.BusinessWorkspace?.canUsePointsAction?.('manage')!==false;
  }
  function clearDisabledSettings() {
    const panel=document.getElementById('pointCardGlobalTicketSettings');
    if(panel){panel.hidden=true;panel.classList.add('hidden');}
    state.savedLimit = null;
    state.updatedAt = '';
    state.pendingActivation = state.draftConflict = false;
    render();
  }
  
  function extensionUrl() {
    const base = String(state.config && state.config.supabaseUrl || '').replace(/\/$/, '');
    return `${base}/functions/v1/pointcard-extension-api`;
  }

  function normalizeLimit(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 50 ? parsed : 1;
  }

  function validLimit(value) {
    if (String(value).trim() === '') return null;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 50 ? parsed : null;
  }

  async function extensionRequest(operation, payload = {}) {
    if (!featureGranted()) {
      const error = new Error('集點卡功能尚未開通，請聯絡總管理員。');
      error.code = 'FEATURE_DISABLED';
      throw error;
    }
    if (window.NativeAdminWorkbench)
      return window.NativeAdminWorkbench.request(operation==='admin.settings.save'?'admin.pointcard.settings.save':'admin.pointcard.settings.get',payload);
    if (!state.config || !state.idToken) throw new Error('尚未取得管理端登入資訊。');
    const response = await fetch(extensionUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: String(state.config.supabasePublishableKey || '') },
      cache: 'no-store',
      body: JSON.stringify({ ...payload, operation, idToken: state.idToken,
        ...(window.BusinessContext?.slug || state.config.business ? { business: String(window.BusinessContext?.slug || state.config.business) } : {}),
      })
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.ok !== true) {
      const error = new Error(result && result.error && result.error.message || '集點卡設定暫時無法完成。');
      error.code = result && result.error && result.error.code || 'API_ERROR';
      throw error;
    }
    return result.data || {};
  }

  function limitText(value) {
    return value === 0 ? '不限張數' : `${value} 張／日`;
  }

  function ensurePanel() {
    let panel = document.getElementById('pointCardGlobalTicketSettings');
    if (panel) return panel;
    const settingsPanel = document.getElementById('cardSettingsPanel');
    const workspace = settingsPanel && settingsPanel.querySelector('.card-workspace');
    if (!settingsPanel || !workspace) return null;

    panel = document.createElement('section');
    panel.id = 'pointCardGlobalTicketSettings';
    panel.className = 'tier-settings usage-policy-card point-card-global-settings';
    panel.setAttribute('aria-labelledby', 'pointCardGlobalTicketSettingsTitle');
    panel.innerHTML = `
      <header class="usage-policy-heading">
        <div><p class="kicker">Point ticket policy</p><h3 id="pointCardGlobalTicketSettingsTitle">集點卡票券使用設定</h3><p>同一位會員在同一天使用的集點卡票券合併計算，跨集點卡或分筆預約也共用額度。</p></div>
        <div class="usage-policy-current"><span id="globalTicketLimitStatusLabel">目前生效</span><strong id="globalTicketCurrentLimit">載入中…</strong></div>
      </header>
      <div class="usage-policy-body">
        <div class="usage-policy-control">
          <label for="globalMaxTicketsPerRedemption">每日最多使用集點卡票券數</label>
          <div class="usage-policy-number"><input id="globalMaxTicketsPerRedemption" type="number" min="0" max="50" step="1" inputmode="numeric" value="1" required aria-describedby="globalMaxTicketsPerRedemptionHint" disabled><span>張／日</span></div>
          <small id="globalMaxTicketsPerRedemptionHint">商家填 0 代表不限張數，填 1–50 表示每位會員的每日上限。階級另設的上限仍適用。</small>
          <div class="usage-policy-presets" role="group" aria-label="快速設定集點卡票券每日張數">
            <button type="button" data-policy-limit="0">不限張數</button><button type="button" data-policy-limit="1">1 張</button><button type="button" data-policy-limit="3">3 張</button><button type="button" data-policy-limit="5">5 張</button><button type="button" data-policy-limit="10">10 張</button>
          </div>
        </div>
        <div class="usage-policy-preview" aria-live="polite"><span>設定預覽</span><strong id="globalTicketPreview">正在讀取設定…</strong><p id="globalTicketPreviewHint">每日上限不會改變各集點卡的集點與兌換條件。</p></div>
      </div>
      <div id="globalTicketSettingMessage" class="form-message hidden" role="status" aria-live="polite"></div>
      <footer class="usage-policy-footer"><span id="globalTicketChangeStatus">設定載入中</span><div class="usage-policy-buttons"><button id="refreshGlobalTicketSettingButton" class="button button-outline" type="button" hidden>重新載入</button><button id="saveGlobalTicketSettingButton" class="button button-dark" type="button" disabled>儲存票券使用設定</button></div></footer>
    `;
    settingsPanel.insertBefore(panel, workspace);
    const input = panel.querySelector('#globalMaxTicketsPerRedemption');
    input.addEventListener('input', render);
    input.addEventListener('change', render);
    panel.querySelectorAll('[data-policy-limit]').forEach((button) => {
      button.addEventListener('click', () => {
        if (state.savedLimit === null || state.saving) return;
        input.value = button.dataset.policyLimit;
        render();
      });
    });
    panel.querySelector('#saveGlobalTicketSettingButton').addEventListener('click', saveSetting);
    panel.querySelector('#refreshGlobalTicketSettingButton').addEventListener('click', () => {
      if (!state.saving) loadSetting().catch(error => showMessage(error.message || '無法載入票券使用設定。', true));
    });
    render();
    return panel;
  }

  function showMessage(message, error = false) {
    const box = document.getElementById('globalTicketSettingMessage');
    if (!box) return;
    box.textContent = message;
    box.classList.toggle('hidden', !message);
    box.classList.toggle('is-error', Boolean(error));
  }

  function render() {
    const panel = document.getElementById('pointCardGlobalTicketSettings');
    if (!panel) return;
    const input = panel.querySelector('#globalMaxTicketsPerRedemption');
    const value = validLimit(input.value);
    const loaded = state.savedLimit !== null;
    const dirty = loaded && (value !== state.savedLimit || state.draftConflict);
    const status = panel.querySelector('#globalTicketChangeStatus');
    const preview = panel.querySelector('#globalTicketPreview');
    const effectiveLabel=panel.querySelector('#globalTicketLimitStatusLabel');
    if(effectiveLabel)effectiveLabel.textContent=
      state.pendingActivation?'預存設定':'目前生效';
    panel.querySelector('#globalTicketCurrentLimit').textContent = loaded ? limitText(state.savedLimit) : '載入中…';
    preview.textContent = value === null ? '請輸入 0–50 的整數' : `商家每日上限 ${limitText(value)}`;
    status.textContent = !loaded ? '設定載入中' : value === null ? '輸入值不正確' : state.draftConflict ? '原設定已變更，請重新確認預存上限' : dirty ? '有尚未儲存的變更' : state.pendingActivation ? '開通後才套用' : '已與目前設定同步';
    panel.querySelector('#globalTicketPreviewHint').textContent = value === 0
      ? '商家不設每日上限。仍須符合階級上限、點數與票券效期等條件。'
      : '跨集點卡合併計數。若階級另有較低上限，依較少的張數計算。';
    input.disabled = !loaded || state.saving;
    input.setAttribute('aria-invalid', String(loaded && value === null));
    panel.querySelector('#saveGlobalTicketSettingButton').disabled = !loaded || state.saving || !dirty || value === null;
    const refresh=panel.querySelector('#refreshGlobalTicketSettingButton');
    refresh.hidden=!state.pendingActivation;
    refresh.disabled=state.saving;
    panel.dataset.dirty = String(dirty);
    panel.querySelectorAll('[data-policy-limit]').forEach((button) => {
      const active = Number(button.dataset.policyLimit) === value;
      button.setAttribute('aria-pressed', String(active));
      button.disabled = !loaded || state.saving;
    });
  }

  async function saveSetting() {
    if (state.saving || state.savedLimit === null) return;
    const input = document.getElementById('globalMaxTicketsPerRedemption');
    const button = document.getElementById('saveGlobalTicketSettingButton');
    if (!input || !button) return;
    const maxTicketsPerRedemption = validLimit(input.value);
    if (maxTicketsPerRedemption === null) { showMessage('請輸入 0–50 的整數。', true); render(); return; }
    state.saving = true;
    button.textContent = '儲存中…';
    showMessage('');
    render();
    try {
      const result = await extensionRequest('admin.settings.save', {
        maxTicketsPerRedemption,
        expectedUpdatedAt: state.updatedAt || ''
      });
      state.updatedAt = String(result.updatedAt || '');
      state.savedLimit = normalizeLimit(result.maxTicketsPerRedemption);
      state.pendingActivation = result.pendingActivation === true;
      state.draftConflict = result.draftConflict === true;
      input.value = String(state.savedLimit);
      showMessage(state.pendingActivation ? '已預存集點卡票券使用設定，開通後才套用。' : state.savedLimit === 0 ? '已儲存，商家不設集點卡票券每日上限。' : `已儲存，商家設定每位會員每日最多可用 ${state.savedLimit} 張集點卡票券。`);
    } catch (error) {
      showMessage(error && error.message || '儲存失敗，請重新載入後再試。', true);
    } finally {
      state.saving = false;
      button.textContent = '儲存票券使用設定';
      render();
    }
  }

  async function waitForLogin() {
    if (!window.MemberAdminSession || typeof window.MemberAdminSession.wait !== 'function') throw new Error('管理端登入服務尚未準備完成。');
    const session = await window.MemberAdminSession.wait();
    state.config = session.config;
    state.idToken = session.idToken;
  }

  async function loadSetting() {
    if (!featureGranted()) { clearDisabledSettings(); return; }
    const panel=document.getElementById('pointCardGlobalTicketSettings');
    if(panel){panel.hidden=false;panel.classList.remove('hidden');}
    if (state.loading) return state.loading;
    state.loading = (async () => {
      const result = await extensionRequest('admin.settings.get');
      // A previous request must not repopulate an already-revoked merchant.
      if (!featureGranted()) { clearDisabledSettings(); return; }
      state.updatedAt = String(result.updatedAt || '');
      state.savedLimit = normalizeLimit(result.maxTicketsPerRedemption);
      state.pendingActivation = result.pendingActivation === true;
      state.draftConflict = result.draftConflict === true;
      const input = document.getElementById('globalMaxTicketsPerRedemption');
      if (input) input.value = String(state.savedLimit);
      showMessage('');
      render();
    })();
    try { await state.loading; } finally { state.loading = null; }
  }

  async function boot() {
    ensurePanel();
    try {
      await waitForLogin();
    } catch (error) {
      showMessage(error && error.message || '無法載入票券使用設定。', true);
      return;
    }
    const refresh = () => {
      if (!featureGranted()) { clearDisabledSettings(); return; }
      const panel = document.getElementById('pointCardGlobalTicketSettings');
      if (!state.saving && panel && (panel.hidden||panel.dataset.dirty !== 'true')) {
        loadSetting().catch((error) => showMessage(error && error.message || '無法同步票券使用設定。', true));
      }
    };
    window.addEventListener('member-admin-data-refreshed', refresh);
    window.addEventListener('member-admin:features-updated', refresh);
    await loadSetting().catch((error) => showMessage(error && error.message || '無法載入票券使用設定。', true));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
