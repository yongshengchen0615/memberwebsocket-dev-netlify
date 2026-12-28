(() => {
  'use strict';

  const rewards = [
    ['membership_join', '入會獎勵', '新會員首次成功加入本店會員時，獎勵發給新會員。'],
    ['referral', '好友邀請獎勵', '對方接受好友邀請後，獎勵發給邀請人。'],
  ];
  const denied = new Set(['BUSINESS_FORBIDDEN', 'OPERATOR_ACTION_FORBIDDEN', 'ADMIN_REQUIRED',
    'PLATFORM_FEATURE_DISABLED', 'AUTH_REQUIRED', 'SESSION_REVOKED', 'REQUEST_SCOPE_CHANGED']);
  const validAmount = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

  function confirms(request, row) {
    const { setting } = request;
    if (row.enabled !== setting.enabled) return false;
    if (!setting.enabled) return true;
    const point = setting.points?.[0];
    return point ? row.points?.[0]?.cardId === point.cardId && row.points[0].amount === point.amount
      : row.serviceMinutes === setting.serviceMinutes;
  }

  // A save confirmation must include both current rows. In particular a lost
  // response replay can return a newer version than the one originally saved.
  function snapshot(data, request) {
    if (!Array.isArray(data?.settings) || data.settings.length !== rewards.length ||
        (request && typeof data.alreadyApplied !== 'boolean')) throw Error();
    return rewards.map(([source]) => {
      const row = data.settings.find(entry => entry?.source === source);
      if (!row || typeof row.enabled !== 'boolean' || !Number.isSafeInteger(row.version) || row.version < 0 ||
          (request?.setting.source === source && (row.version <= request.expectedVersion ||
            (row.version === request.expectedVersion + 1 ? !confirms(request, row) : !data.alreadyApplied)))) throw Error();
      if (!row.enabled && row.points == null && row.serviceMinutes == null) return row;
      const point = Array.isArray(row.points) && row.points.length === 1 && row.points[0];
      if (point && typeof point.cardId === 'string' && point.cardId && validAmount(point.amount, 100) &&
          row.serviceMinutes == null) return row;
      if (row.points == null && validAmount(row.serviceMinutes, 1440)) return row;
      throw Error();
    });
  }

  function mount(list, scope, current, clear) {
    const { config, idToken } = scope.session;
    const template = document.getElementById('memberRewardTemplate');
    const rows = [];
    const unavailable = new Map();
    let cards, busy = false, stale = false;

    function populateCards(row, selected) {
      const options = [new Option('請選擇集點卡', '')];
      for (const [id, title] of cards) options.push(new Option(title, id));
      if (selected && !cards.has(selected)) {
        const missing = new Option('原集點卡無法使用', selected);
        missing.disabled = true;
        options.push(missing);
      }
      row.fields.cardId.replaceChildren(...options);
      row.fields.cardId.value = selected;
    }

    function updateCards(fresh = false) {
      // An old snapshot cannot undo a server rejection. A later catalog
      // must show either deactivation or a newer revision of the card.
      if (fresh && unavailable.size) {
        const active = new Map(scope.cards.filter(card => card.status === 'active' && !card.expired)
          .map(card => [card.cardId, Date.parse(card.updatedAt)]));
        for (const [id, rejectedAt] of unavailable) {
          if (!active.has(id) || active.get(id) > rejectedAt) unavailable.delete(id);
        }
      }
      cards = new Map(scope.cards.filter(card => card.status === 'active' && !card.expired && !unavailable.has(card.cardId))
        .map(card => [card.cardId, card.title]));
      for (const row of rows) {
        populateCards(row, row.fields.cardId.value);
        render(row);
      }
    }

    function apply(row, saved, message = '') {
      Object.assign(row, { saved, dirty: false, conflict: false, pending: null, message });
      const point = saved.points?.[0];
      const fields = row.fields;
      fields.enabled.checked = saved.enabled;
      const usePoints = point ? cards.has(point.cardId) || !scope.serviceTime :
        cards.size > 0 && (!saved.serviceMinutes || !scope.serviceTime);
      fields.kind.value = usePoints ? 'points' : 'serviceTime';
      fields.amount.value = point?.amount ?? '';
      fields.serviceMinutes.value = saved.serviceMinutes ?? '';
      populateCards(row, point?.cardId || '');
    }

    function pauseOnly(saved) {
      return saved.enabled && (saved.points ? !cards.has(saved.points[0].cardId) : !scope.serviceTime);
    }

    function render(row) {
      const { saved, form, fields, pending, conflict } = row;
      const pause = pauseOnly(saved);
      const allowed = cards.size > 0 || scope.serviceTime;
      const enabled = fields.enabled.checked;
      const points = fields.kind.value === 'points';
      const point = saved.points?.[0];
      const value = point ? (cards.get(point.cardId) || '集點') + ' ' + point.amount + ' 點'
        : saved.serviceMinutes ? '服務時間 ' + saved.serviceMinutes + ' 分鐘' : '';
      const summary = form.querySelector('[data-current-reward]');
      summary.hidden = !value;
      summary.textContent = value ? (saved.enabled ? '目前贈送　' : '上次設定　') + value : '';
      form.querySelector('fieldset').disabled = busy || !!pending || conflict;
      fields.enabled.disabled = !saved.enabled && !allowed;
      form.querySelector('[data-options]').hidden = !enabled || pause;
      for (const radio of fields.kind) {
        radio.disabled = radio.value === 'points' ? !cards.size : !scope.serviceTime;
        radio.parentElement.hidden = radio.disabled;
      }
      form.querySelector('[data-points]').hidden = !points;
      fields.serviceMinutes.parentElement.hidden = points;
      row.reload.disabled = busy || !!pending;
      row.submit.disabled = busy || conflict || (!pending && (!row.dirty || (enabled && (!allowed || pause))));
      row.submit.textContent = pending && !busy ? '重試原請求' : '儲存';
      const restriction = pause ? '目前獎勵無法編輯，只能停用。'
        : !allowed ? '沒有可用的獎勵類型。請確認獎勵權限與集點卡狀態。' : '';
      row.status.textContent = row.message || restriction ||
        (row.dirty ? '尚未儲存。重新載入會捨棄此項的變更。' : saved.enabled ? '已啟用' : '已停用');
    }

    function draft(row) {
      const { fields, saved } = row;
      const setting = { source: saved.source, enabled: fields.enabled.checked };
      if (!setting.enabled) return setting;
      if (pauseOnly(saved)) return null;
      if (fields.kind.value === 'points') {
        const cardId = fields.cardId.value;
        const amount = fields.amount.valueAsNumber;
        if (!cards.has(cardId)) row.message = '請選擇有效的集點卡。';
        else if (!validAmount(amount, 100)) row.message = '請輸入 1 到 100 的整數點數。';
        else return { ...setting, points: [{ cardId, amount }] };
      } else if (fields.kind.value === 'serviceTime' && scope.serviceTime) {
        const serviceMinutes = fields.serviceMinutes.valueAsNumber;
        if (validAmount(serviceMinutes, 1440)) return { ...setting, serviceMinutes };
        row.message = '請輸入 1 到 1440 的整數分鐘。';
      }
      return null;
    }

    function createRow([source, title, explanation]) {
      const form = template.content.firstElementChild.cloneNode(true);
      form.dataset.rewardSource = source;
      form.setAttribute('aria-label', title);
      form.querySelector('h4').textContent = title;
      form.querySelector('[data-explanation]').textContent = explanation;
      const row = { form, fields: form.elements, status: form.querySelector('[role="status"]'),
        submit: form.querySelector('[type="submit"]'), reload: form.querySelector('[data-reload]') };
      form.oninput = () => {
        if (!current() || busy || row.pending || row.conflict) return;
        row.message = '';
        row.dirty = true;
        render(row);
      };
      form.onsubmit = event => {
        event.preventDefault();
        if (!current() || busy || row.conflict || row.submit.disabled) return;
        if (!row.pending) {
          const setting = draft(row);
          if (!setting) return render(row);
          row.pending = { requestId: crypto.randomUUID(), expectedVersion: row.saved.version, setting };
        }
        void sync(row, row.pending);
      };
      row.reload.onclick = () => { if (!row.pending) void sync(row); };
      return row;
    }

    function conflict(row) {
      row.pending = null;
      row.conflict = true;
      row.message = '設定已變更。重新載入此項會捨棄未儲存的變更。';
    }

    function failed(target, request, error) {
      const code = error?.code;
      if (denied.has(code) || [401, 403].includes(error?.status)) return clear();
      if (!target && rows.length) {
        for (const row of rows) if (!row.pending && !row.conflict && !row.dirty) {
          row.message = '同步失敗，請重新載入此項。';
        }
      } else if (!target) {
        list.textContent = '無法讀取獎勵設定。';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'button button-outline';
        retry.textContent = '重新載入';
        retry.onclick = () => sync();
        list.append(retry);
      } else if (!request) {
        target.message = '無法讀取最新設定，請重新載入此項。';
      } else if (code === 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE') {
        target.pending = null;
        target.message = '這張集點卡已失效。請改選有效集點卡或停用獎勵。';
        const rejected = request.setting.points?.[0].cardId;
        if (rejected) unavailable.set(rejected, Date.parse(scope.cards.find(card => card.cardId === rejected)?.updatedAt));
        updateCards();
      } else if (code === 'PLATFORM_CONFLICT' || code === 'PLATFORM_REQUEST_CONFLICT' || error?.status === 409) {
        conflict(target);
      } else if (error?.status === 429 || code === 'RATE_LIMITED') {
        target.message = '無法確認是否儲存成功。請稍候再重試原請求。';
      } else if (error?.status >= 400 && error.status < 500 && error.status !== 408 && code !== 'API_RESPONSE_UNCERTAIN') {
        target.pending = null;
        target.message = '儲存失敗，請檢查設定後再試。';
      } else {
        target.message = '無法確認是否儲存成功。請重試原請求，避免重複更新。';
      }
    }

    // Queue at most one reread after a completed same-shop bootstrap.
    // Do not mount or query an unopened/hidden editor on a revision tick.
    function refreshVisible(changed = false) {
      if (changed) stale = true;
      if (!stale || busy || !rows.length || !current() || document.hidden || !list.getClientRects().length) return;
      stale = false;
      void sync();
    }

    // Serialize requests within this editor. Never let a response for one
    // source replace another source's draft, expectedVersion or retry key.
    async function sync(target, request) {
      if (busy || !current()) return;
      busy = true;
      if (!rows.length) list.textContent = '正在讀取獎勵設定…';
      else if (target) target.message = request ? '正在儲存…' : '正在重新載入…';
      rows.forEach(render);
      try {
        const action = request ? 'admin.membership-rewards.save' : 'admin.membership-rewards.get';
        const data = await window.MemberSystem.request(config, 'admin', idToken, action, request || {});
        if (!current()) return;
        const settings = snapshot(data, request);
        if (!rows.length) {
          rows.push(...rewards.map(createRow));
          list.replaceChildren(...rows.map(row => row.form));
        }
        rows.forEach((row, index) => {
          const saved = settings[index];
          if (row === target || (!row.dirty && !row.pending && !row.conflict)) {
            const message = row === target && request ? (data.alreadyApplied ? '先前已儲存，已顯示最新設定。' : '已儲存') : '';
            apply(row, saved, message);
          } else if (!row.pending && row.saved.version !== saved.version) conflict(row);
        });
      } catch (error) {
        if (current()) failed(target, request, error);
      } finally {
        busy = false;
        if (current()) {
          rows.forEach(render);
          refreshVisible();
        }
      }
    }

    updateCards();
    void sync();
    return { updateCards, refreshVisible };
  }

  window.AdminMembershipRewards = Object.freeze({ mount });
})();
