(() => {
  'use strict';
  const element = key => document.getElementById('platinum' + key);
  const panel = element('Settings'), form = element('Rules'), candidates = element('Candidates');
  if (!panel) return;
  let scope = null;

  function note(text, tone = '') {
    element('AdminMessage').textContent = text;
    element('AdminMessage').dataset.tone = tone;
  }

  function clear() {
    scope = null;
    panel.hidden = true;
    panel.open = false;
    form.hidden = true;
    form.reset();
    candidates.replaceChildren();
    element('Cards').replaceChildren();
    element('Review').hidden = true;
    element('State').textContent = '';
    note('');
  }

  function current(view) {
    return view && view === scope && view.session === window.MemberAdminSession.get() &&
      view.session?.config.business === view.business && view.generation === window.BusinessContext?.generation &&
      (!window.BusinessContext || window.BusinessContext.slug === view.business);
  }

  function apply(data) {
    const business = data.business?.slug;
    if (!business || data.authorization === 'platform-root' || data.operatorCapabilities?.platinumExchange !== true ||
        !['membership','points','booking'].every(key => data.features?.[key] === true)) return clear();
    if (scope?.business === business && current(scope)) return;
    clear();
    scope = { business, session:window.MemberAdminSession.get(), generation:window.BusinessContext?.generation };
    panel.hidden = !current(scope);
  }

  // The first workspace bootstrap precedes establishment of the admin session.
  window.addEventListener('member-admin-session-ready', () => {
    if (!scope) return;
    if (scope.session) return clear();
    scope.session = window.MemberAdminSession.get();
    panel.hidden = !current(scope);
  });
  for (const event of ['member-admin-session-cleared','native-admin:access-ended','member:access-ended']) {
    window.addEventListener(event,clear);
  }

  function render(view, data) {
    view.data = data;
    view.dirty = false;
    form.hidden = false;
    element('State').textContent = data.enabled ? '已開啟' : '已停用';
    element('Minutes').value = data.minutes ?? '';
    element('Points').value = data.points ?? '';
    element('Limit').value = data.weeklyLimit ?? '';
    element('Cards').replaceChildren(...data.cards.map(card => {
      const label = document.createElement('label'), checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'cardId';
      checkbox.value = card.cardId;
      checkbox.checked = data.cardIds.includes(card.cardId);
      label.append(checkbox,card.title);
      return label;
    }));
    if (!data.cards.length) element('Cards').textContent = '請先建立有效的集點卡。';
    element('Save').textContent = data.enabled ? '儲存規則' : '儲存並開啟';
    element('Pause').hidden = !data.enabled;
    element('Review').hidden = !data.enabled;
    candidates.replaceChildren(...data.pending.map(row => {
      const item = document.createElement('li'), title = document.createElement('span'), button = document.createElement('button');
      const summary = [row.date, (row.nextDay ? '隔日 ' : '') + row.time, row.memberCode, row.services, row.minutes + ' 分鐘'].join(' · ');
      title.textContent = summary;
      button.textContent = '確認已收款';
      button.type = 'button';
      button.className = 'button button-outline';
      button.addEventListener('click', () => {
        if (!current(view) || view.data !== data || view.busy || !allowReload()) return;
        if (!window.confirm(summary + '\n已收到這位會員上述項目的服務費，要列入可兌換時數嗎？')) return;
        const { bookingId, participantId, revision, minutes } = row;
        void request('admin.platinum.confirm', {
          payment:{ bookingId, participantId, revision, minutes, paid:true },
          requestId:crypto.randomUUID(), expectedVersion:data.version,
        }, '已確認收款，已列入可兌換時數。');
      });
      item.append(title,button);
      return item;
    }));
    const offset = data.offset || 0;
    element('Page').textContent = data.pending.length ? '第 ' + (offset+1) + ' 到 ' + (offset+data.pending.length) + ' 筆' : '本頁沒有待確認的服務。';
    element('Previous').hidden = offset === 0;
    element('Next').hidden = !data.hasMore;
  }

  function allowReload() {
    return !scope?.dirty || window.confirm('繼續會捨棄尚未儲存的規則，確定繼續嗎？');
  }

  async function request(action, payload, success = '') {
    const view = scope;
    if (!current(view) || view.busy) return;
    view.busy = true;
    for (const el of panel.querySelectorAll('input,button')) el.disabled = true;
    note(action === 'admin.platinum.get' ? '讀取中…' : '處理中…');
    try {
      const { config, idToken } = view.session;
      const data = await window.MemberSystem.request(config,'admin',idToken,action,payload);
      if (!current(view)) return;
      if (payload.requestId && data?.requestId !== payload.requestId) throw new Error('RECEIPT_UNCERTAIN');
      render(view,data);
      note(data.alreadyApplied ? '先前已處理，已顯示最新狀態。' : success,'success');
    } catch (error) {
      if (!current(view)) return;
      if ([401,403].includes(error.status)) return clear();
      if (action !== 'admin.platinum.get' && ![400,409].includes(error.status)) {
        form.hidden = true;
        element('Review').hidden = true;
        view.data = null;
        note('尚未確認結果，請先重新讀取再核對。','error');
      } else {
        note(error.message || '無法完成，請重新讀取。','error');
      }
    } finally {
      if (current(view)) {
        view.busy = false;
        for (const el of panel.querySelectorAll('input,button')) el.disabled = false;
      }
    }
  }

  const load = (offset = 0) => request('admin.platinum.get',{ offset });
  panel.addEventListener('toggle',()=>{ if (panel.open && !scope?.dirty) void load(); });
  element('Reload').addEventListener('click',()=>{ if (allowReload()) void load(); });
  element('Next').addEventListener('click',()=>{ if (scope?.data?.hasMore && allowReload()) void load((scope.data.offset || 0)+50); });
  element('Previous').addEventListener('click',()=>{ if (scope?.data?.offset && allowReload()) void load(Math.max(0,scope.data.offset-50)); });
  form.addEventListener('input',()=>{ if (scope) scope.dirty = true; });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (!current(scope) || !scope.data || scope.busy) return;
    const cardIds = new FormData(form).getAll('cardId');
    if (!cardIds.length) return note('請選擇至少一張有效的集點卡。','error');
    const minutes = element('Minutes').valueAsNumber, points = element('Points').valueAsNumber;
    const weeklyLimit = element('Limit').valueAsNumber;
    if (weeklyLimit < points) return note('每週上限須足以兌換一次。','error');
    if (!window.confirm('開啟 ' + cardIds.length + ' 張集點卡，每 ' + minutes + ' 分鐘換 ' + points + ' 點，每人每週最多 ' + weeklyLimit + ' 點。確認儲存？')) return;
    void request('admin.platinum.save',{ requestId:crypto.randomUUID(), expectedVersion:scope.data.version,
      setting:{ enabled:true, cardIds, minutes, points, weeklyLimit } },'已儲存兌換規則。');
  });
  element('Pause').addEventListener('click',()=>{
    if (!current(scope) || !scope.data?.enabled || scope.busy || !allowReload()) return;
    if (!window.confirm('暫停後保留既有餘額與兌換紀錄。尚未確認收款的服務及暫停期間的服務，重新開啟後不會補計。確定暫停？')) return;
    void request('admin.platinum.save',{ requestId:crypto.randomUUID(), expectedVersion:scope.data.version,
      setting:{ enabled:false } },'已停用兌換。');
  });
  window.AdminPlatinumExchange = Object.freeze({ apply });
})();
