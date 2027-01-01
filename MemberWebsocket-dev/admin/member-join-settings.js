// Loaded only when an authorized administrator opens 入會設定.
(() => {
  'use strict';
  const denied = new Set(['AUTH_REQUIRED', 'BUSINESS_FORBIDDEN', 'ADMIN_REQUIRED', 'OPERATOR_ACTION_FORBIDDEN',
    'SESSION_REVOKED', 'PLATFORM_FEATURE_DISABLED', 'WORKBENCH_ACTION_UNAVAILABLE', 'WORKBENCH_SESSION_INVALID',
    'REQUEST_SCOPE_CHANGED']);
  const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

  function mount(container, owner, current, clear) {
    const { config, idToken } = owner.session;
    const form = document.getElementById('memberJoinSettingsTemplate').content.querySelector('form').cloneNode(true);
    const fieldset = form.querySelector('fieldset');
    const enabled = form.elements.enabled;
    const options = form.querySelector('[data-join-options]');
    const list = form.querySelector('[data-join-technicians]');
    const status = form.querySelector('[role="status"]');
    const reload = form.querySelector('[data-reload]');
    const save = form.querySelector('[type="submit"]');
    let version = null, busy = false, dirty = false;

    function render() {
      options.hidden = !enabled.checked;
      fieldset.disabled = busy || version === null;
      save.disabled = fieldset.disabled || !dirty;
      reload.disabled = busy;
    }

    function show(data, request) {
      const seen = new Set();
      if (!Number.isSafeInteger(data?.version) || data.version < 0 || typeof data.enabled !== 'boolean'
          || !Array.isArray(data.technicians) || typeof data.alreadyApplied !== 'boolean'
          || (request && (data.version <= request.expectedVersion || (!data.alreadyApplied &&
            (data.version !== request.expectedVersion + 1 || data.enabled !== request.setting.enabled))))) throw Error();
      const counts = new Map();
      for (const row of data.technicians) {
        if (!uuid.test(row?.technicianId) || seen.has(row.technicianId) || typeof row.name !== 'string' || !row.name.trim()
            || typeof row.visible !== 'boolean' || typeof row.exclusive !== 'boolean') throw Error();
        counts.set(row.name, (counts.get(row.name) || 0) + 1);
        seen.add(row.technicianId);
      }
      const labels = data.technicians.map(row => {
        const label = document.createElement('label');
        const name = document.createElement('span');
        // The existing shop name contains any staff number. Only disambiguate
        // duplicate names, never use the display sort order as a staff number.
        name.textContent = row.name + (counts.get(row.name) > 1 ? ' · ' + row.technicianId.slice(-6) : '')
          + (row.exclusive ? '（會員專屬技師）' : '');
        const option = document.createElement('span');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = row.technicianId;
        input.checked = row.visible;
        option.append(input, '顯示於入會名單');
        label.append(name, option);
        return label;
      });
      list.replaceChildren(...labels);
      if (!labels.length) list.textContent = '目前沒有符合預約條件的技師。';
      version = data.version;
      enabled.checked = data.enabled;
      dirty = false;
      status.textContent = request ? (data.alreadyApplied ? '已儲存，已顯示最新設定。' : '已儲存入會設定。') : '';
    }

    async function sync(request) {
      if (!current() || busy) return;
      busy = true;
      status.textContent = request ? '正在儲存…' : '正在讀取入會設定…';
      render();
      try {
        const action = request ? 'admin.member-join-technicians.save' : 'admin.member-join-technicians.get';
        const data = await window.MemberSystem.request(config, 'admin', idToken, action, request || {});
        if (current()) show(data, request);
      } catch (error) {
        if (!current()) return;
        if (denied.has(error?.code) || [401, 403].includes(error?.status)) return clear();
        // An unknown outcome or stale version must be reloaded before another
        // write. Never overwrite a concurrent edit with a fresh revision.
        version = null;
        if (!request) status.textContent = '無法讀取入會設定，請重新載入。';
        else if (error?.code === 'PLATFORM_CONFLICT' || error?.code === 'INVALID_JOIN_TECHNICIANS') {
          status.textContent = '設定或技師名單已變更，本次未儲存。請重新載入後再選擇。';
        } else status.textContent = '無法確認是否已儲存，請重新載入後核對最新名單。';
      } finally {
        busy = false;
        if (current()) render();
      }
    }

    form.addEventListener('change', () => {
      if (busy || !current() || version === null) return;
      dirty = true;
      status.textContent = '';
      render();
    });
    reload.addEventListener('click', () => sync());
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy || !current() || !dirty || version === null) return;
      const setting = { enabled: enabled.checked };
      if (setting.enabled) setting.visibleTechnicianIds = [...list.querySelectorAll('input:checked')].map(input => input.value);
      void sync({ requestId: crypto.randomUUID(), expectedVersion: version, setting });
    });
    container.replaceChildren(form);
    void sync();
    return {
      refreshVisible() {
        if (!dirty && !busy && !document.hidden && form.getClientRects().length) void sync();
      },
    };
  }
  window.AdminMemberJoinSettings = Object.freeze({ mount });
})();
