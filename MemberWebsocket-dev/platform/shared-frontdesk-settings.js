(() => {
  'use strict';
  const PREFIX = 'platform.root.frontdesk-shared.';
  const STORE_FIELDS = [
    ['enabled', '開放此商家使用共用櫃檯'],
    ['shareStaffRoster', '採用共用櫃檯人員名冊'],
    ['shareRejectionPolicy', '採用共用拒絕預約設定'],
    ['allowConfirm', '允許共用櫃檯確認預約'],
    ['allowReject', '允許共用櫃檯拒絕預約'],
    ['allowNotify', '允許共用櫃檯接收通知']
  ];
  const STATUSES = {pending:'待審核', approved:'已核准', rejected:'未通過', suspended:'已停用'};
  const staffLabel = person => (person.displayName || '未設定顯示名稱') + '（' +
    (STATUSES[person.status] || '狀態待確認') + ' · ' + person.id.slice(-8) + '）';
  const node = (tag, text) => {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    return item;
  };
  function field(label, tag, props = {}) {
    const wrap = node('label', label);
    const control = Object.assign(node(tag), props);
    if (props.type === 'checkbox') {
      wrap.className = 'shared-frontdesk-check';
      wrap.prepend(control);
    } else wrap.append(control);
    return {wrap, control};
  }
  function picker(label, options, value) {
    const result = field(label, 'select');
    result.control.setAttribute('aria-label', label);
    for (const [key, title] of options) {
      const option = node('option', title);
      option.value = key;
      result.control.append(option);
    }
    if (value && options.some(([key]) => key === value)) result.control.value = value;
    return result;
  }
  function button(label, handler, type = 'button') {
    const result = node('button', label);
    result.type = type;
    if (type !== 'submit') result.className = 'secondary';
    if (handler) result.addEventListener('click', handler);
    return result;
  }
  function checkbox(label, value, disabled = false) {
    return field(label, 'input', {type:'checkbox', checked:value === true, disabled});
  }
  function reasonFields(legend, data) {
    const box = node('fieldset');
    box.append(node('legend', legend));
    const title = field('下拉式選單標題', 'input', {maxLength:60, value:data.dropdownTitle || ''});
    const list = node('div');
    list.className = 'shared-frontdesk-reasons';
    const rows = [];
    function markChanged() { box.dispatchEvent(new Event('input', {bubbles:true})); }
    const add = button('新增原因', () => {
      if (rows.length >= 30) return;
      addReason({id:'custom_' + crypto.randomUUID(),enabled:true}, true);
      markChanged();
    });
    function addReason(reason, focus = false) {
      const row = node('fieldset');
      row.append(node('legend', '拒絕原因'));
      const name = field('櫃檯端選項名稱', 'input', {required:true, maxLength:120, value:reason.label || ''});
      const description = field('會員端拒絕原因說明', 'textarea',
        {required:true, maxLength:400, rows:3, value:reason.memberDescription || ''});
      const conflict = checkbox('需要設定衝突時間並登記現場預約', reason.requiresConflictTime);
      const vacation = checkbox('有休假技師（自動產生會員端說明）', reason.hasVacationTechnicians);
      const read = () => ({id:reason.id,label:name.control.value.trim(),memberDescription:description.control.value.trim(),
        enabled:true,requiresConflictTime:conflict.control.checked,hasVacationTechnicians:vacation.control.checked});
      rows.push(read);
      row.append(name.wrap, description.wrap, conflict.wrap, vacation.wrap,
        button('移除此原因', () => {
          rows.splice(rows.indexOf(read), 1);
          row.remove();
          add.hidden = false;
          markChanged();
          add.focus();
        }));
      list.append(row);
      add.hidden = rows.length >= 30;
      if (focus) name.control.focus();
    }
    for (const reason of data.reasons || []) addReason(reason);
    box.append(title.wrap, list, add);
    return {box, read:() => ({dropdownTitle:title.control.value.trim(), reasons:rows.map(read => read())})};
  }

  let unmount;
  function clear() {
    unmount?.();
    unmount = undefined;
  }
  function mount(root, request) {
    clear();
    if (!root) return;
    const editor = root.querySelector('[data-shared-frontdesk-editor]');
    const status = root.querySelector('[data-shared-frontdesk-status]');
    let alive = true, busy = false, dirty = false, data, merchantSource, pending, blocked = false;
    let tab = 'portal', storeId, staffId;
    const say = message => { status.textContent = message; };
    const refresh = button('重新讀取設定', () => {
      if (busy || pending || (dirty && !window.confirm('捨棄尚未儲存的共用櫃檯設定？'))) return;
      void load();
    });
    const retry = button('重試同一筆儲存', () => { if (pending && !busy) void write(); });
    const controls = node('div');
    controls.className = 'form-actions';
    const area = node('fieldset');
    area.setAttribute('aria-label', '共用櫃檯設定');
    controls.append(refresh, retry);
    function lock() {
      refresh.disabled = busy || Boolean(pending);
      retry.hidden = !pending;
      retry.disabled = busy;
      area.disabled = busy || blocked || Boolean(pending);
    }
    function form(action, caption, read) {
      const result = node('form');
      result.addEventListener('input', () => { dirty = true; });
      result.addEventListener('submit', event => {
        event.preventDefault();
        if (!data || busy || pending || blocked) return;
        const payload = read();
        if (!payload) return;
        pending = {action, payload:{...payload,expectedVersion:action==='source.save'?merchantSource.version:data.version,requestId:crypto.randomUUID()}};
        void write();
      });
      return {result, save:button(caption, null, 'submit')};
    }
    function portal() {
      const cfg = data.portal;
      const enabled = checkbox('啟用共用櫃檯入口', cfg.enabled);
      const channel = field('登入 Channel ID', 'input',
        {value:cfg.loginChannelId || '', pattern:'[0-9]{5,30}', required:true, maxLength:30, autocomplete:'off', inputMode:'numeric'});
      const liff = field('櫃檯 LIFF ID／入口網址', 'input',
        {value:cfg.liffId || '', required:true, maxLength:132, autocomplete:'off', spellcheck:false});
      liff.control.autocapitalize = 'none';
      liff.control.placeholder = '例如 2012345678-abc123 或 https://liff.line.me/…';
      const f = form('portal.save', '儲存共用入口', () => {
        const loginChannelId = channel.control.value.trim();
        const input = liff.control.value.trim();
        const liffId = /^(?:https:\/\/liff\.line\.me\/)?([0-9]{5,30}-[A-Za-z0-9_-]{1,80})\/?$/.exec(input)?.[1];
        if (!liffId || !liffId.startsWith(loginChannelId + '-')) {
          liff.control.setCustomValidity('請輸入屬於此登入 Channel 的 LIFF ID 或 https://liff.line.me/ 入口網址。');
          liff.control.reportValidity();
          return;
        }
        if (cfg.loginChannelId && (loginChannelId !== cfg.loginChannelId || liffId !== cfg.liffId) &&
          !window.confirm('更換共用登入設定會使原入口的人員身分與授權失效。確定要更換？')) return;
        return {enabled:enabled.control.checked,loginChannelId,liffId};
      });
      for (const input of [channel.control,liff.control]) input.addEventListener('input', () => liff.control.setCustomValidity(''));
      const endpointUrl = new URL('/frontdesk-shared/', location.origin).href;
      const endpoint = node('div');
      endpoint.className = 'frontdesk-endpoint';
      const endpointCopy = button('複製 Endpoint URL', async () => {
        try {
          await navigator.clipboard.writeText(endpointUrl);
          if (alive) say('已複製 Endpoint URL。');
        } catch {
          if (alive) say('無法使用剪貼簿，請手動選取並複製 Endpoint URL。');
        }
      });
      endpoint.append(node('strong', 'Endpoint URL'), node('code', endpointUrl), endpointCopy);
      f.result.append(node('p', cfg.enabled && cfg.liffId ? '共用入口目前已啟用。' : '共用入口目前未開放，需完成 LINE 設定並啟用。'),
        liff.wrap, channel.wrap, endpoint, node('p', '將此網址貼到 LINE Developers 的 LIFF Endpoint URL，並開啟 openid。'), enabled.wrap);
      if (/^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$/.test(cfg.liffId || '') && cfg.enabled) {
        const link = node('a', '開啟共用櫃檯 LINE 入口');
        link.href = 'https://liff.line.me/' + cfg.liffId;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        f.result.append(link);
      }
      f.result.append(f.save);
      return f.result;
    }
    function sourceFromMerchant() {
      if (!merchantSource) return node('p', '正在讀取可提供共用入口的商家…');
      const model = merchantSource;
      const options = [['', '不指定商家'], ...model.stores.map(row =>
        [row.tenantId, row.name + '（' + row.business + '）'])];
      if (model.tenantId && !model.sourceReady)
        options.push([model.tenantId, '目前來源尚未就緒']);
      const selected = picker('共用入口與通知來源商家', options, model.tenantId);
      const f = form('source.save', '儲存來源商家', () => {
        const tenantId = selected.control.value || null;
        if (tenantId === model.tenantId) return;
        if (model.tenantId && !window.confirm('變更來源後，其他商家必須重新選用，不會自動把預約通知改寄給新的商家。確定更換？')) return;
        return {tenantId};
      });
      const selectionChanged = () => { f.save.disabled = (selected.control.value || null) === model.tenantId; };
      selected.control.addEventListener('change', selectionChanged);
      selectionChanged();
      f.result.append(node('p', '指定商家既有的 LINE 櫃檯入口及通知。其他商家自行選用後，通知才會送給來源商家已驗證且開啟通知的櫃檯人員。'),
        node('p', '選用不會授予跨商家查看、確認或拒絕預約的權限。'),
        selected.wrap, f.save);
      return f.result;
    }
    function pickerWithChange(label, options, current, set) {
      const result = picker(label, options, current);
      const previous = result.control.value;
      result.control.addEventListener('change', () => {
        if (dirty && !window.confirm('捨棄尚未儲存的共用櫃檯設定？')) {
          result.control.value = previous;
          return;
        }
        dirty = false;
        set(result.control.value);
        render();
        area.querySelectorAll('select')[label === '設定分類' ? 0 : 1]?.focus();
      });
      return result;
    }
    function stores(grants) {
      const container = node('div');
      const options = data.stores.map(store => [store.tenantId,store.name + '（' + store.business + '）']);
      if (!options.length) return node('p','沒有符合櫃檯及預約功能資格的商家。');
      const selector = pickerWithChange('商家', options, storeId, id => {storeId = id;});
      const store = data.stores.find(row => row.tenantId === selector.control.value);
      container.append(selector.wrap, node('p', store.merchantOptedIn === true
        ? '商家已選擇共用櫃檯，仍須經總管理員開放並另外授權人員。'
        : '商家目前使用本地櫃檯。總管理員的設定不會代替商家選擇共用。'));
      if (!grants) {
        const fields = STORE_FIELDS.map(([key,label]) => [key,checkbox(label,store[key])]);
        const f = form('store.save', '儲存商家範圍', () => ({tenantId:store.tenantId,
          ...Object.fromEntries(fields.map(([key,entry]) => [key,entry.control.checked]))}));
        f.result.append(node('p','未開放的商家保留本地櫃檯；共用櫃檯不會自動取得商家的確認、拒絕或通知權限。'),
          ...fields.map(([,entry]) => entry.wrap), f.save);
        container.append(f.result);
        return container;
      }
      const grantOptions = data.staff.filter(person => person.status === 'approved' ||
        data.grants.some(grant => grant.tenantId === store.tenantId && grant.staffId === person.id));
      if (!grantOptions.length) {
        container.append(node('p','此商家尚無已核准人員可授權。'));
        return container;
      }
      const employee = pickerWithChange('櫃檯人員', grantOptions.map(person =>
        [person.id,staffLabel(person)]),
      staffId, id => {staffId = id;});
      const person = grantOptions.find(row => row.id === employee.control.value);
      const current = data.grants.find(row => row.tenantId === store.tenantId && row.staffId === person.id) || {};
      const allowed = store.enabled && store.merchantOptedIn === true && person.status === 'approved';
      const canReview = allowed && (store.allowConfirm || store.allowReject);
      const canNotify = allowed && store.allowNotify;
      const review = checkbox('可依此商家的確認／拒絕設定處理預約', current.canReview, !canReview && !current.canReview);
      const notice = checkbox('可接收此商家的櫃檯通知', current.canNotify, !canNotify && !current.canNotify);
      const f = form('grant.save','儲存此商家的人員權限', () => {
        if ((!canReview && review.control.checked) || (!canNotify && notice.control.checked)) {
          say('請先取消目前無法使用的權限，再儲存。');
          return;
        }
        return {tenantId:store.tenantId,staffId:person.id,canReview:review.control.checked,canNotify:notice.control.checked};
      });
      f.save.disabled = !canReview && !canNotify && !current.canReview && !current.canNotify;
      f.result.append(review.wrap, notice.wrap, f.save);
      container.append(employee.wrap, f.result);
      return container;
    }
    function staff() {
      const container = node('div');
      if (!data.staff.length) return node('p','目前沒有共用櫃檯人員申請。');
      const selector = pickerWithChange('櫃檯人員', data.staff.map(person =>
        [person.id,staffLabel(person)]),
      staffId, id => {staffId = id;});
      const person = data.staff.find(row => row.id === selector.control.value);
      const options = Object.entries(STATUSES).filter(([key]) => key !== 'pending' && key !== person.status);
      const next = picker('審核結果', [['','請選擇'], ...options]);
      next.control.required = true;
      const f = form('staff.review','儲存審核結果', () => ({
        staffId:person.id,staffVersion:person.version,status:next.control.value
      }));
      f.result.append(node('p','核准僅開放共用人員資格，不會自動取得任何商家的權限。'), next.wrap, f.save);
      container.append(selector.wrap, f.result);
      return container;
    }
    function policy() {
      const ordinary = reasonFields('拒絕新預約',data.rejectionPolicy);
      const modification = reasonFields('拒絕修改預約',data.rejectionPolicy.modification || {});
      const f = form('rejection-policy.save', '儲存兩類拒絕原因', () => ({
        rejectionPolicy:{...ordinary.read(),modification:modification.read()}
      }));
      f.result.append(node('p','只套用至使用共用拒絕原因的商家；各店原有原因與歷史預約紀錄不會被覆寫。'),
        ordinary.box, modification.box, f.save);
      return f.result;
    }
    function render() {
      if (!data) return;
      const selection = pickerWithChange('設定分類', [
        ['portal','共用櫃檯登入入口'], ['source','指定商家入口與通知'], ['staff','櫃檯人員申請與權限'],
        ['stores','商家共用範圍'], ['grants','確認／拒絕預約與通知權限'],
        ['policy','拒絕預約設定']
      ], tab, key => {tab = key; if (key==='source' && !merchantSource) void load();});
      area.replaceChildren(selection.wrap,
        tab === 'portal' ? portal() : tab === 'source' ? sourceFromMerchant() : tab === 'staff' ? staff() : tab === 'policy' ? policy() : stores(tab === 'grants'));
      lock();
    }
    async function load(saved = false) {
      if (!alive) return;
      busy = true;
      lock();
      say('正在讀取共用櫃檯設定…');
      try {
        const next = await request(PREFIX + 'get', {});
        if (!alive) return;
        if (!Number.isInteger(next?.version) || !next.portal || !next.rejectionPolicy ||
            ![next.staff,next.stores,next.grants].every(Array.isArray)) throw new Error('伺服器回傳的設定不完整。');
        if (tab === 'source') {
          const source = await request(PREFIX + 'source.get', {});
          if (!alive) return;
          if (!Number.isInteger(source?.version) || !Array.isArray(source.stores))
            throw new Error('無法讀取共用來源商家。');
          merchantSource = source;
        }
        data = next;
        dirty = false;
        blocked = false;
        render();
        say(saved ? '共用櫃檯設定已儲存。' : '');
      } catch (error) {
        if (!alive) return;
        blocked = true;
        say((saved ? '設定已儲存，但無法載入最新資料：' : '暫時無法載入共用櫃檯設定：') + error.message);
      } finally { busy = false; if (alive) lock(); }
    }
    async function write() {
      busy = true;
      lock();
      say('正在儲存共用櫃檯設定…');
      try {
        const result = await request(PREFIX + pending.action, pending.payload);
        if (!alive) return;
        if (!Number.isInteger(result?.version)) throw new Error('儲存回應尚未確認。');
        pending = undefined;
        await load(true);
      } catch (error) {
        if (!alive) return;
        if (error.uncertain || error.status >= 500 || !error.status) {
          say('儲存結果尚未確認。請按「重試同一筆儲存」，系統不會重複送出新操作。');
        } else {
          pending = undefined;
          blocked = error.status === 409;
          say(blocked && (!error.code || error.code==='PLATFORM_CONFLICT') ? '設定已被其他總管理員更新。請重新讀取後再套用變更。' : error.message);
        }
      } finally { busy = false; if (alive) lock(); }
    }
    function toggle() {
      if (root.open && !data && !busy) void load();
    }
    area.disabled = true;
    editor.append(controls, area);
    lock();
    root.addEventListener('toggle', toggle);
    root.hidden = false;
    unmount = () => {
      alive = false;
      root.removeEventListener('toggle', toggle);
      root.hidden = true;
      root.open = false;
      editor.replaceChildren();
      say('');
    };
  }
  window.RootSharedFrontdeskSettings = {mount, clear};
})();
