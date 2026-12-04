(() => {
  'use strict';

  const getAction = 'platform.frontdesk.shared-ops.get';
  const saveAction = 'platform.frontdesk.shared-ops.save';
  const sessions = new WeakMap();
  const notOwner = error => error?.code === 'FRONTDESK_SHARED_OPS_OWNER_REQUIRED';

  function clear(root) {
    if (!root) return;
    sessions.delete(root);
    root.hidden = true;
    root.replaceChildren();
  }

  function mount({ root, request }) {
    if (!root || typeof request !== 'function') return;
    clear(root);
    const instance = {};
    sessions.set(root, instance);
    const current = () => sessions.get(root) === instance;
    root.innerHTML = `
      <h3 id="frontdeskSharedOpsHeading">櫃檯作業模式</h3>
      <p>選擇櫃檯人員、拒絕原因及確認／拒絕預約由這間商家管理，或採用總管理端共用設定。LINE 通知來源另行設定，不會跟著切換。</p>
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
      <p data-shared-ops-status role="status" aria-live="polite"></p>`;
    const form = root.querySelector('form');
    const select = root.querySelector('select');
    const save = form.querySelector('[type=submit]');
    const refresh = form.querySelector('[data-shared-ops-refresh]');
    const entry = root.querySelector('[data-shared-ops-entry]');
    const status = root.querySelector('[data-shared-ops-status]');
    let model = null, busy = false;

    function controls() {
      form.setAttribute('aria-busy', String(busy));
      select.disabled = busy || !model;
      save.disabled = busy || !model || (select.value === 'shared') === model.enabled;
      refresh.disabled = busy;
    }
    function accept(data) {
      if (data?.canManage === false) { clear(root); return false; }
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
        if (notOwner(error)) { clear(root); return; }
        // Do not reveal owner controls when role/readiness could not be verified.
        if (model) status.textContent = error?.message || '無法重新讀取，請再試一次。';
      } finally {
        busy = false;
        if (current()) controls();
      }
    }
    select.addEventListener('change', controls);
    refresh.addEventListener('click', () => void load());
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
        if (notOwner(error)) { clear(root); return; }
        status.textContent = error?.uncertain
          ? '無法確認是否已儲存，請先重新讀取目前設定。'
          : error?.message || '無法儲存，設定未確認變更。';
      } finally {
        busy = false;
        if (current()) controls();
      }
    });
    void load();
  }

  window.FrontdeskSharedOpsMode = { mount, clear };
})();
