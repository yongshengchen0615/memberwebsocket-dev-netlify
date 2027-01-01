(() => {
  'use strict';
  const element = id => document.getElementById('platinum' + id);
  const panel = element('Wallet'), target = element('Target'), submit = element('Submit');
  if (!panel) return;
  let scope = null;

  function message(text, tone = '') {
    element('Message').textContent = text;
    element('Message').dataset.tone = tone;
  }

  function clear() {
    scope = null;
    panel.hidden = true;
    panel.open = false;
    target.replaceChildren();
    for (const key of ['Balance', 'Terms', 'Allowance', 'Difference', 'Selection', 'Message']) element(key).textContent = '';
  }

  function current(view) {
    const session = window.MemberSystem.getSession('points');
    return view && view === scope && session?.idToken === view.token && session.config === view.config &&
      view.config.business === view.business && view.generation === window.BusinessContext?.generation &&
      (!window.BusinessContext || window.BusinessContext.slug === view.business);
  }

  function available(data) {
    return data.missingMinutes === 0 && data.remainingPoints >= data.points && data.cards.length > 0;
  }

  function describeSelection() {
    const selected = target.selectedOptions[0];
    element('Selection').textContent = selected ? '已選擇「' + selected.text + '」' : '';
  }
  target.addEventListener('change', describeSelection);

  function render() {
    const { data, pending, busy, needsRefresh } = scope;
    // A changed rule or retired card must not relabel an unverified transaction.
    if (pending) {
      element('Balance').textContent = '等待確認';
      element('Terms').textContent = '使用 ' + pending.minutes + ' 分鐘，將 ' + pending.points + ' 點存入「' + pending.title + '」。';
      element('Allowance').textContent = '';
      element('Difference').textContent = '';
      target.replaceChildren(new Option(pending.title, pending.input.cardId));
      element('Selection').textContent = '';
      target.disabled = true;
      submit.disabled = busy;
      submit.textContent = busy ? '處理中…' : '重試同一筆兌換';
      return;
    }
    element('Balance').textContent = '可換 ' + data.availableMinutes + ' 分鐘';
    element('Terms').textContent = '每 ' + data.minutes + ' 分鐘可換 ' + data.points + ' 點';
    element('Allowance').textContent = '每週跨卡合計上限 ' + data.weeklyLimit + ' 點，本週剩餘 ' + data.remainingPoints + ' 點。每週一台灣時間 00:00 重設。';
    const notes = [];
    if (data.adjustmentMinutes) notes.push('服務已更正，新時數將先抵扣 ' + data.adjustmentMinutes + ' 分鐘。');
    if (data.missingMinutes) notes.push('還差 ' + data.missingMinutes + ' 分鐘。');
    if (data.remainingPoints < data.points) notes.push('本週額度不足，請下週再來。');
    if (!data.cards.length) notes.push('目前沒有可兌換的集點卡。');
    element('Difference').textContent = notes.join(' ');
    const previous = target.value;
    target.replaceChildren(...data.cards.map(card => new Option(card.title, card.cardId)));
    if (data.cards.some(card => card.cardId === previous)) target.value = previous;
    describeSelection();
    target.disabled = busy || needsRefresh || !data.cards.length;
    submit.disabled = busy || (!needsRefresh && !available(data));
    submit.textContent = busy ? '處理中…' : needsRefresh ? '重新讀取餘額' : '兌換 ' + data.points + ' 點';
  }

  function apply({ data, profile, config, token, refresh }) {
    const member = profile?.memberCode, business = config?.business;
    if (!member || !business || !token || data?.enabled !== true || profile.tierKey !== 'platinum' ||
        profile.membershipTierEnabled === false || !Array.isArray(data.cards)) return clear();
    if (!current(scope) || scope.member !== member || scope.business !== business || scope.token !== token) {
      clear();
      scope = { member, business, token, config, generation:window.BusinessContext?.generation, pending:null, busy:false };
      if (!current(scope)) return clear();
    }
    // A late realtime refresh can arrive while the verified response is in flight.
    // Keep the request identity until the matching receipt has been returned.
    Object.assign(scope, { data, refresh, needsRefresh:false });
    panel.hidden = false;
    render();
  }

  submit.addEventListener('click', async () => {
    const view = scope;
    if (!current(view)) return clear();
    if (view.busy) return;
    const { data } = view;
    if (!view.pending && !view.needsRefresh) {
      const card = data.cards.find(row => row.cardId === target.value);
      if (!card || !available(data)) return;
      if (!window.confirm('使用 ' + data.minutes + ' 分鐘，將 ' + data.points + ' 點存入「' + card.title + '」？')) return;
      view.pending = {
        input:{ requestId:crypto.randomUUID(), cardId:card.cardId, expectedVersion:data.version, expectedCount:data.count },
        title:card.title, minutes:data.minutes, points:data.points,
      };
    }
    const operation = view.pending;
    view.busy = true;
    render();
    let outcome = '';
    try {
      if (operation) {
        const receipt = await window.MemberSystem.request(view.config,'points',view.token,
          'user.pointcard.platinum.exchange',operation.input);
        if (!current(view)) return;
        if (receipt?.requestId !== operation.input.requestId || receipt.cardId !== operation.input.cardId ||
            receipt.minutes !== operation.minutes || receipt.points !== operation.points) throw new Error('RECEIPT_UNCERTAIN');
        view.pending = null;
        outcome = '已兌換 ' + receipt.points + ' 點，存入「' + operation.title + '」。';
        message(outcome, 'success');
      }
      view.needsRefresh = true;
      await view.refresh();
      if (!outcome && current(view)) message('餘額已更新。');
    } catch (error) {
      if (!current(view)) return;
      if (!view.pending) {
        message(outcome + '餘額尚未更新，請重新讀取。', 'error');
      } else if ([400,401,403,409].includes(error.status)) {
        view.pending = null;
        view.needsRefresh = true;
        message(error.message || '無法兌換，請重新讀取。', 'error');
      } else {
        message('這筆兌換尚未確認，請重試同一筆或重新整理後核對。', 'error');
      }
    } finally {
      if (current(view)) { view.busy = false; render(); }
      else if (view === scope) clear();
    }
  });
  window.addEventListener('member:access-ended',clear);
  window.PlatinumWallet = Object.freeze({ apply });
})();
