(() => {
  'use strict';

  const getAction = 'platform.frontdesk.shared-ops.get';
  const saveAction = 'platform.frontdesk.shared-ops.save';
  const sessions = new WeakMap();
  const notOwner = error => error?.code === 'FRONTDESK_SHARED_OPS_OWNER_REQUIRED';

  function clear(root) {
    if (!root) return;
    const sourceRoot = sessions.get(root)?.sourceRoot;
    sessions.delete(root);
    if (sourceRoot) {
      sourceRoot.hidden = true;
      sourceRoot.replaceChildren();
    }
    root.hidden = true;
    root.replaceChildren();
  }

  function mount({ root, sourceRoot, request, sourceOnly=false }) {
    if ((sourceOnly&&!sourceRoot) || !root || typeof request !== 'function') return;
    clear(root);
    const instance = { sourceRoot };
    sessions.set(root, instance);
    const current = () => sessions.get(root) === instance;
    root.innerHTML = `
      <h3 id="frontdeskSharedOpsHeading">櫃檯作業模式</h3>
      <p>選擇櫃檯人員、拒絕原因及確認／拒絕預約由這間商家管理，或採用總管理端共用設定。共用入口與 LINE 通知請到下方「LINE 設定」，不會跟著切換。</p>
      <form data-shared-ops-form>
        <label for="frontdeskSharedOpsMode">作業模式</label>
        <select id="frontdeskSharedOpsMode" disabled>
          <option value="local">本商家獨立管理</option>
          <option value="shared">使用總管理端共用作業</option>
        </select>
        <p data-shared-ops-description>切換不會刪除已儲存的本商家櫃檯設定。共用人員只能切換至已授權的商家。</p>
        <p><a data-shared-ops-entry target="_blank" rel="noopener noreferrer" hidden>開啟共用櫃檯入口</a></p>
        <button type="submit" class="frontdesk-primary" disabled>儲存作業模式</button>
        <button type="button" data-shared-ops-refresh>重新讀取目前設定</button>
      </form>
      <form data-merchant-source-form>
        <h3>總管理員指定的共用櫃檯</h3>
        <p>選用指定商家的櫃檯入口與通知，不必到下方的「櫃檯通知來源」選單切換。</p>
        <p data-merchant-source-state role="status" aria-live="polite">正在確認是否可以選用共用櫃檯…</p>
        <div data-merchant-source-controls hidden>
          <label data-merchant-source-toggle><input type="checkbox" data-merchant-source-enabled disabled> 使用共用入口與通知</label>
          <label data-merchant-source-name-field hidden>櫃檯商家顯示名稱
            <input type="text" maxlength="120" data-merchant-source-name>
          </label>
          <p data-merchant-source-name-help hidden>必填，最多 60 字。只顯示在共用櫃檯的預約與通知，不會變更正式商家名稱。</p>
          <p><a data-merchant-source-entry target="_blank" rel="noopener noreferrer" hidden>開啟來源商家的櫃檯入口</a></p>
          <button type="submit" class="frontdesk-primary" disabled>儲存共用通知選擇</button>
        </div>
        <button type="button" data-merchant-source-refresh>重新讀取共用來源</button>
      </form>
      <p data-shared-ops-status role="status" aria-live="polite"></p>`;
    const form = root.querySelector('form');
    const select = root.querySelector('select');
    const save = form.querySelector('[type=submit]');
    const refresh = form.querySelector('[data-shared-ops-refresh]');
    const entry = root.querySelector('[data-shared-ops-entry]');
    const status = root.querySelector('[data-shared-ops-status]');
    let model = null, busy = false, sourceModel = null, sourceBusy = false, ownerRequired = false;
    const sourceForm = root.querySelector('[data-merchant-source-form]');
    if (sourceRoot) {
      sourceRoot.replaceChildren(sourceForm);
      sourceRoot.hidden = false;
    }
    const sourceControls = sourceForm.querySelector('[data-merchant-source-controls]');
    const sourceState = sourceForm.querySelector('[data-merchant-source-state]');
    const sourceEnabled = sourceForm.querySelector('[data-merchant-source-enabled]');
    const sourceToggle = sourceForm.querySelector('[data-merchant-source-toggle]');
    const sourceName = sourceForm.querySelector('[data-merchant-source-name]');
    const sourceNameField = sourceForm.querySelector('[data-merchant-source-name-field]');
    const sourceNameHelp = sourceForm.querySelector('[data-merchant-source-name-help]');
    const validSourceName = value => value.length>0 && Array.from(value).length<=60 && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
    const sourceEntry = sourceForm.querySelector('[data-merchant-source-entry]');
    const sourceSave = sourceForm.querySelector('[type="submit"]');
    const sourceRefresh = sourceForm.querySelector('[data-merchant-source-refresh]');
    const updateSourceControls = () => {
      const isSource=sourceModel?.isSource===true;
      sourceToggle.hidden=isSource;
      sourceEnabled.disabled=sourceBusy||!sourceModel||isSource||(!sourceModel.sourceReady&&!sourceModel.selected&&!sourceModel.needsSourceReview);
      const showName=(isSource||sourceEnabled.checked)&&!sourceControls.hidden;
      sourceNameField.hidden=sourceNameHelp.hidden=!showName;
      sourceName.required=showName;
      sourceName.disabled=!showName||sourceBusy||(!isSource&&(sourceEnabled.disabled||!sourceModel?.sourceReady));
      sourceNameHelp.textContent=isSource
        ? '最多 60 字。顯示在本商家櫃檯工作台，不會變更正式商家名稱、入口或通知。'
        : '必填，最多 60 字。只顯示在共用櫃檯的預約與通知，不會變更正式商家名稱。';
      sourceSave.textContent=isSource
        ? (sourceOnly?'預存櫃檯顯示名稱':'儲存櫃檯顯示名稱')
        : (sourceOnly?'預存共用通知選擇':'儲存共用通知選擇');
      const name=sourceName.value.trim();
      sourceSave.disabled=isSource
        ? sourceBusy||!validSourceName(name)||(name===sourceModel.displayName&&!sourceModel.needsSourceReview)
        : sourceEnabled.disabled||(showName&&(!sourceModel?.sourceReady||!validSourceName(name)))||
          (!sourceModel.needsSourceReview&&sourceEnabled.checked===sourceModel.selected&&(!showName||name===sourceModel.displayName));
      sourceRefresh.disabled = sourceBusy;
    };
    function resetSource(message) {
      sourceModel = null;
      sourceEnabled.checked = false;
      sourceName.value = '';
      sourceEntry.hidden = true;
      sourceEntry.removeAttribute('href');
      sourceControls.hidden = true;
      sourceState.textContent = message;
      updateSourceControls();
    }
    function requireOwner() {
      // Operations consent has its own owner gate. It must not hide the
      // separately authorized notification-source editor below.
      ownerRequired = true;
      model = null;
      root.hidden = true;
      controls();
    }
    function acceptSource(data) {
      if (!current()) return;
      if (data?.canManage === false) {
        resetSource('目前無法確認你有此商家的櫃檯設定權限。');
        return;
      }
      if (!Number.isInteger(data?.version) || typeof data.isSource !== 'boolean' || typeof data.active !== 'boolean')
        throw new Error('Invalid assigned source view');
      sourceModel = {...data,selected:data.selected===true || data.active,
        displayName:typeof data.displayName==='string'?data.displayName:'',
        displayNameVersion:Number.isInteger(data.displayNameVersion)?data.displayNameVersion:0};
      sourceName.value=sourceModel.displayName;
      sourceControls.hidden = false;
      sourceEnabled.checked = sourceModel.selected;
      sourceState.textContent = sourceOnly
        ? data.needsSourceReview ? '原共用來源或設定已變更，請重新確認預存內容。'
          : data.hasPendingSource ? '已預存；開通預約與櫃檯後才套用。'
          : '可先儲存，開通預約與櫃檯後才套用。'
        : data.isSource
        ? '此商家是共用櫃檯來源，可設定本商家的櫃檯顯示名稱。'
        : data.active
        ? '使用「' + data.sourceName + '」的櫃檯入口與通知，預約仍屬於本商家。'
        : !data.sourceReady
        ? sourceModel.selected
          ? '來源目前無法接收通知，暫用本商家設定；也可取消選用。'
          : '目前沒有可接收通知的來源商家，保留本商家設定。'
        : data.wasSelected
        ? '共用來源已更換，請重新選用「' + data.sourceName + '」。'
        : '可選用「' + data.sourceName + '」的櫃檯入口與通知。';
      sourceEntry.hidden = sourceOnly || !(data.active && /^[0-9]{5,30}-[A-Za-z0-9_-]+$/.test(data.liffId || '') &&
        /^[a-z][a-z0-9-]{2,39}$/.test(data.business || ''));
      if (sourceEntry.hidden) sourceEntry.removeAttribute('href');
      else sourceEntry.href = 'https://liff.line.me/' + data.liffId + '?' + new URLSearchParams({business:data.business});
      updateSourceControls();
    }
    async function loadSource() {
      if (!current() || sourceBusy) return;
      sourceBusy = true;
      updateSourceControls();
      try { acceptSource(await request('platform.frontdesk.shared-ops.source.get')); }
      catch (error) {
        if (current()) resetSource(notOwner(error)
          ? '目前無法確認你有此商家的櫃檯設定權限。'
          : '暫時無法載入共用來源。請重新讀取再試。');
      } finally { sourceBusy = false; if (current()) updateSourceControls(); }
    }
    sourceRefresh.addEventListener('click', () => void loadSource());
    sourceEnabled.addEventListener('change', updateSourceControls);
    sourceName.addEventListener('input', updateSourceControls);
    sourceForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!current() || sourceSave.disabled) return;
      const enabled = sourceEnabled.checked;
      const isSource=sourceModel.isSource;
      const sourceVersion=sourceModel.version, displayNameVersion=sourceModel.displayNameVersion;
      const displayName=sourceName.value.trim();
      if (!sourceOnly && !isSource && !window.confirm(enabled && sourceModel.selected ? '確定儲存共用櫃檯顯示名稱？' : enabled
        ? '新預約通知會發給來源商家的櫃檯人員。預約資料及確認權限仍屬於本商家。確定選用？'
        : '停止共用後，新的預約通知將使用本商家原本的設定。確定停止？')) return;
      sourceBusy = true;
      updateSourceControls();
      try {
        const result=isSource
          ? await request('platform.frontdesk.shared-ops.source.label.save',{sourceVersion,displayName,displayNameVersion})
          : await request('platform.frontdesk.shared-ops.source.save',{enabled,sourceVersion,displayName:enabled?displayName:null,displayNameVersion});
        acceptSource(result);
        if (!sourceOnly && isSource && current() && sourceModel?.isSource) sourceState.textContent='已儲存本商家的櫃檯顯示名稱。';
      }
      catch (error) {
        if (current()) resetSource(error.message || '無法確認是否儲存，請重新讀取設定。');
      } finally { sourceBusy = false; if (current()) updateSourceControls(); }
    });

    function controls() {
      form.setAttribute('aria-busy', String(busy));
      select.disabled = busy || !model;
      save.disabled = busy || !model || (select.value === 'shared') === model.enabled;
      refresh.disabled = busy;
    }
    function accept(data) {
      if (ownerRequired) return false;
      if (data?.canManage === false) { requireOwner(); return false; }
      if (typeof data?.enabled !== 'boolean' || typeof data?.rootConfigured !== 'boolean' ||
          typeof data?.rootEnabled !== 'boolean' || typeof data?.active !== 'boolean') {
        throw new Error('無法確認目前的櫃檯作業模式，請重新讀取設定。');
      }
      model = data;
      select.value = model.enabled ? 'shared' : 'local';
      entry.hidden = !(model.active && /^\d{5,30}-[A-Za-z0-9_-]+$/.test(model.sharedLiffId || ''));
      if (entry.hidden) entry.removeAttribute('href');
      else entry.href = 'https://liff.line.me/' + model.sharedLiffId;
      root.hidden = false;
      return true;
    }
    function readiness() {
      if (model.active) return '目前使用總管理端共用作業。下方人員與拒絕原因是本商家獨立設定，不會變更共用設定。';
      if (!model.enabled) return model.rootConfigured
        ? '目前由本商家獨立管理。'
        : '目前由本商家獨立管理。可先同意共用，等總管理端完成設定後再生效。';
      if (!model.rootConfigured) return '商家已同意共用，總管理端尚未完成共用櫃檯設定。可切回本商家獨立管理。';
      if (!model.rootEnabled) return '商家已同意共用，等總管理端為此商家開啟後才會生效。';
      return '共用作業尚未生效，請重新讀取目前設定。';
    }
    async function load() {
      if (!current() || busy) return;
      busy = true;
      controls();
      try {
        const data = await request(getAction);
        if (current() && accept(data)) status.textContent = readiness();
      } catch (error) {
        if (!current()) return;
        if (notOwner(error)) { requireOwner(); return; }
        // Do not reveal owner controls when role/readiness could not be verified.
        if (model) status.textContent = error?.message || '無法重新讀取，請再試一次。';
      } finally {
        busy = false;
        if (current()) controls();
      }
    }
    select.addEventListener('change', controls);
    refresh.addEventListener('click', () => { void load(); void loadSource(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!current() || save.disabled) return;
      const enabled = select.value === 'shared';
      busy = true;
      status.textContent = '正在儲存作業模式…';
      controls();
      try {
        const result = await request(saveAction, { enabled });
        if (current() && accept(result)) status.textContent = result.enabled === enabled
          ? '已儲存。' + readiness() : '後端回傳的模式未變更。' + readiness();
      } catch (error) {
        if (!current()) return;
        if (notOwner(error)) { requireOwner(); return; }
        status.textContent = error?.uncertain
          ? '無法確認是否已儲存，請先重新讀取目前設定。'
          : error?.message || '無法儲存，設定未確認變更。';
      } finally {
        busy = false;
        if (current()) controls();
      }
    });
    if(!sourceOnly)void load();
    void loadSource();
  }

  window.FrontdeskSharedOpsMode = { mount, clear };
})();
