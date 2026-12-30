(() => {
  'use strict';

  const state = {
    requestId: '',
    pending: null,
    fingerprint: '',
    receiver: null,
    selectedFriend: null,
    receiverGeneration: 0,
    friendGeneration: 0,
    busy: false,
    activeCardId: '',
    activeCardTitle: '',
    activeAvailableStamps: null,
    activeTransferEligible: false,
    memberCode: '',
    options: new Map(),
    loaded: false,
    refreshPromise: null,
    refreshQueued: false
  };

  let practice=null;
  const practiceScope=()=>JSON.stringify([session()?.idToken || '',session()?.config?.business || '',window.BusinessContext?.slug || '',window.BusinessContext?.generation || 0,state.memberCode]);
  const practiceValid=()=>Boolean(practice&&practice.scope===practiceScope()&&practice.scopeValid()&&session()&&!state.pending&&!document.body.hasAttribute('data-member-idle-locked')&&practice.cardId===currentCardId()&&transferableBalance(practice.cardId)===practice.balance&&practice.balance>0);
  function practiceStep() {
    const get=id=>document.getElementById(id);
    if (!practiceValid() || get('pointTransferModal').classList.contains('hidden')) return;
    if (practice.completed) return ['pointTransferClose','模擬轉贈完成。關閉後可繼續練習使用票券。'];
    const choice=get('pointTransferFriendSelect');
    if (!get('pointTransferFriendPicker').hidden && choice.getClientRects().length) {
      return choice.value ? ['pointTransferUseFriend','使用這位練習好友的編號。']
        : ['pointTransferFriendSelect','選擇練習好友，不會讀取真實好友名單。'];
    }
    const code=get('pointTransferMemberCode').value.trim().toUpperCase();
    if (code!=='PRACTICE-RECEIVER') return ['pointTransferMemberCode','第 1 步・從好友名單選擇練習好友，或填入 PRACTICE-RECEIVER。'];
    const amount=get('pointTransferAmount');
    if (!amount.validity.valid || !Number.isSafeInteger(amount.valueAsNumber) || amount.valueAsNumber>practice.balance)
      return ['pointTransferAmount','第 2 步・填入可用點數以內的正整數，例如 1 點。'];
    if (state.receiver?.memberCode!==code) return ['pointTransferLookup','第 3 步・確認收件會員。改過點數或編號要重新確認。'];
    return ['pointTransferSubmit','第 4 步・核對收件人和點數，送出後再確認。這次不會扣點。'];
  }
  function startPractice(scopeValid){
    const cardId=currentCardId(),balance=transferableBalance(cardId);
    if(practice||state.pending||state.busy||!session()||!state.memberCode||balance<=0||typeof scopeValid!=='function'||!scopeValid()||document.body.hasAttribute('data-member-idle-locked')||!document.getElementById('pointTransferModal')?.classList.contains('hidden'))return false;
    practice={scope:practiceScope(),scopeValid,cardId,balance,completed:false};return true;
  }
  function stopPractice(){
    if(!practice)return;
    practice=null;state.friendGeneration++;closeModal();window.NativePagePractice?.refresh?.();
  }
  const invalidPractice=()=>{if(practice&&!practiceValid()){stopPractice();return true;}return false;};
  function newRequestId() {
    const value = window.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(36).slice(2);
    return 'pt-' + value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 90);
  }

  function session() {
    return window.MemberSystem?.getSession?.('points') || null;
  }

  function setMessage(message, error = false) {
    const target = document.getElementById('pointTransferMessage');
    if (!target) return;
    target.textContent = String(message || '');
    target.classList.toggle('hidden', !message);
    target.classList.toggle('error', Boolean(error));
  }

  function pendingKey() { return 'point-transfer-pending:v1:' + state.memberCode; }
  function savePending(value) {
    state.pending = value;
    try {
      if (value) window.sessionStorage.setItem(pendingKey(), JSON.stringify(value));
      else window.sessionStorage.removeItem(pendingKey());
    } catch (_) { /* In-memory idempotency still covers this tab. */ }
    updateOpenButton();
  }
  function restorePending() {
    state.pending = null;
    if (!state.memberCode) return;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(pendingKey()) || 'null');
      if (saved && /^[A-Za-z0-9_-]{8,120}$/.test(saved.requestId) && typeof saved.cardId === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(saved.memberCode) && Number.isSafeInteger(saved.amount) && saved.amount > 0) state.pending = saved;
    } catch (_) { /* Never reuse malformed saved instructions. */ }
  }
  function lockFields() {
    const pending = Boolean(state.pending);
    for (const id of ['pointTransferMemberCode','pointTransferAmount','pointTransferLookup','pointTransferChooseFriend','pointTransferManual','pointTransferUseFriend','pointTransferFriendSelect']) {
      const element = document.getElementById(id);
      if (element) element.disabled = state.busy || pending;
    }
  }
  function clearReceiver() {
    if (state.pending) return;
    state.receiverGeneration += 1;
    state.receiver = null;
    state.requestId = '';
    state.fingerprint = '';
    renderReceiver();
  }

  function selectFriend(friend) {
    state.selectedFriend = friend;
    document.getElementById('pointTransferLookup').textContent = friend ? '確認收件好友：' + friend.displayName : '確認收件會員';
    document.getElementById('pointTransferMemberCode').closest('label').classList.toggle('hidden', Boolean(friend));
    document.getElementById('pointTransferManual').classList.toggle('hidden', !friend);
  }
  function recipientLabel() {
    return state.selectedFriend?.memberCode === state.receiver.memberCode
      ? state.selectedFriend.displayName
      : `${state.receiver.displayName}（${state.receiver.memberCode}）`;
  }

  function renderReceiver() {
    const target = document.getElementById('pointTransferReceiver');
    if (!target) return;
    if (!state.receiver) {
      target.textContent = '';
      target.classList.add('hidden');
      return;
    }
    target.textContent = `收件會員：${recipientLabel()}`;
    target.classList.remove('hidden');
  }

  function ensureModal() {
    let modal = document.getElementById('pointTransferModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'pointTransferModal';
    modal.className = 'point-transfer-modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'pointTransferTitle');
    modal.innerHTML = `
      <section class="point-transfer-card">
        <div class="point-transfer-heading">
          <div>
            <p class="point-transfer-kicker">Member transfer</p>
            <h2 id="pointTransferTitle">點數轉贈</h2>
            <p id="pointTransferCardSummary" class="point-transfer-card-summary">目前集點卡</p>
          </div>
          <button id="pointTransferClose" class="point-transfer-close" type="button" aria-label="關閉點數轉贈">×</button>
        </div>
        <section class="point-transfer-own-code" aria-label="我的會員編號">
          <div class="point-transfer-own-code-text">
            <span>我的會員編號</span>
            <strong id="pointTransferOwnMemberCode">讀取中…</strong>
          </div>
        </section>
        <form id="pointTransferForm" class="point-transfer-form">
          <input id="pointTransferCard" type="hidden">
          <label>
            <span>收件會員編號</span>
            <input id="pointTransferMemberCode" type="text" maxlength="40" autocomplete="off" placeholder="例如 MXXXXXXXXXX" required>
          </label>
          <div class="point-transfer-recipient-actions">
            <button id="pointTransferChooseFriend" class="point-transfer-secondary-button" type="button">從好友名單選擇</button>
            <button id="pointTransferManual" class="point-transfer-secondary-button hidden" type="button">改用會員編號</button>
          </div>
          <div id="pointTransferFriendPicker" class="point-transfer-friend-picker" hidden>
            <label for="pointTransferFriendSelect">已接受的好友</label>
            <select id="pointTransferFriendSelect"><option value="">請先載入好友</option></select>
            <button id="pointTransferUseFriend" class="point-transfer-secondary-button" type="button">使用選取的好友</button>
            <p id="pointTransferFriendStatus" role="status" aria-live="polite"></p>
            <button id="pointTransferFriendCancel" class="point-transfer-secondary-button" type="button">取消</button>
          </div>
          <button id="pointTransferLookup" class="point-transfer-secondary-button" type="button">確認收件會員</button>
          <p id="pointTransferReceiver" class="point-transfer-receiver hidden"></p>
          <label>
            <span>轉贈點數</span>
            <input id="pointTransferAmount" type="number" min="1" step="1" inputmode="numeric" required>
          </label>
          <p id="pointTransferBalanceHint" class="point-transfer-balance-hint"></p>
          <button id="pointTransferSubmit" class="point-transfer-submit" type="submit">確認轉贈</button>
          <p id="pointTransferMessage" class="point-transfer-message hidden" role="status" aria-live="polite"></p>
        </form>
      </section>`;

    document.body.append(modal);
    modal.querySelector('#pointTransferClose').addEventListener('click', closeModal);
    modal.addEventListener('click', (event) => {
      if (event.target === modal && !state.busy) closeModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.classList.contains('hidden') && !state.busy) closeModal();
    });

    const code = modal.querySelector('#pointTransferMemberCode');
    const amount = modal.querySelector('#pointTransferAmount');
    [code, amount].forEach((input) => input.addEventListener('input', clearReceiver));
    modal.querySelector('#pointTransferManual').addEventListener('click', () => {
      if (state.busy || state.pending) return;
      selectFriend(null);
      code.value = '';
      clearReceiver();
      setMessage('');
      code.focus();
    });
    modal.querySelector('#pointTransferLookup').addEventListener('click', lookupReceiver);
    modal.querySelector('#pointTransferChooseFriend').addEventListener('click', () => {
      if (state.busy || state.pending) return;
      const picker = document.getElementById('pointTransferFriendPicker');
      if (window.MemberPanelDialog?.open(picker, {title: '選擇轉贈好友', opener: document.getElementById('pointTransferChooseFriend'), stop: () => { state.friendGeneration++; }})) void loadFriendChoices();
    });
    modal.querySelector('#pointTransferFriendCancel').addEventListener('click', () => window.MemberPanelDialog?.close(document.getElementById('pointTransferFriendPicker')));
    modal.querySelector('#pointTransferUseFriend').addEventListener('click', () => {
      if (state.busy || state.pending) return;
      const select = document.getElementById('pointTransferFriendSelect');
      const chosen = select.value;
      if (!chosen) return setMessage('請先選擇好友。', true);
      const input = modal.querySelector('#pointTransferMemberCode');
      selectFriend({memberCode:chosen.toUpperCase(), displayName:select.selectedOptions[0].textContent});
      input.value = chosen;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      window.MemberPanelDialog?.close(document.getElementById('pointTransferFriendPicker'));
      void lookupReceiver();
    });
    modal.querySelector('#pointTransferForm').addEventListener('submit', submitTransfer);
    return modal;
  }

  async function loadFriendChoices() {
    const picker = document.getElementById('pointTransferFriendPicker');
    const select = document.getElementById('pointTransferFriendSelect');
    const status = document.getElementById('pointTransferFriendStatus');
    const s = session();
    if (invalidPractice() || !s || !picker || !select || !status || state.pending) return;
    const currentMember = state.memberCode;
    const generation = ++state.friendGeneration;
    select.disabled = true;
    select.replaceChildren(new Option('請選擇好友', ''));
    status.textContent = '正在載入好友…';
    try {
      const response = practice ? {friends:[{memberCode:'PRACTICE-RECEIVER',displayName:'練習好友',status:'accepted'}]} : await window.MemberSystem.request(s.config, 'points', s.idToken, 'member.friend.list');
      if (generation !== state.friendGeneration || picker.hidden || state.memberCode !== currentMember || !session()) return;
      const friends = (Array.isArray(response?.friends) ? response.friends : []).filter(friend =>
        friend.status === 'accepted' && /^[A-Za-z0-9_-]{4,40}$/.test(String(friend.memberCode || '')) &&
        String(friend.memberCode).toUpperCase() !== currentMember.toUpperCase());
      for (const friend of friends) select.add(new Option(
        String(friend.displayName || '好友'), friend.memberCode));
      status.textContent = friends.length ? '選擇好友後仍需確認收件會員及點數。' : '目前沒有已接受的好友，可改用會員編號。';
    } catch (error) {
      if (generation === state.friendGeneration) status.textContent = error?.message || '好友載入失敗，請取消後重試或輸入會員編號。';
    } finally { if (generation === state.friendGeneration) select.disabled = false; }
  }

  function updateOwnMemberCode() {
    const output = document.getElementById('pointTransferOwnMemberCode');
    if (output) output.textContent = state.memberCode || '尚未取得會員編號';
    const copyButton = document.getElementById('pointTransferCopyOwnCode');
    if (copyButton) {
      copyButton.disabled = !state.memberCode || !session();
      copyButton.textContent = '複製會員編號';
    }
  }

  function currentCardId() {
    return String(
      state.activeCardId ||
      document.getElementById('activeCardView')?.dataset.cardId ||
      ''
    );
  }

  function transferableBalance(cardId) {
    const option = state.options.get(cardId);
    const apiBalance = Number(option?.balance);
    // The options API exposes the raw balance, which includes points already
    // committed to bookings. Only the point-card bootstrap publishes the
    // balance after general/snapshot reservations. Fail closed until both agree.
    if (!option || !state.loaded || !state.activeTransferEligible ||
        cardId !== state.activeCardId || !Number.isFinite(state.activeAvailableStamps) ||
        !Number.isFinite(apiBalance)) return 0;
    return Math.max(0, Math.min(state.activeAvailableStamps, apiBalance));
  }

  function updateOpenButton() {
    const button = document.getElementById('pointTransferButton');
    if (!button) return;
    const cardId = currentCardId();
    const option = state.options.get(cardId);
    const balance = transferableBalance(cardId);
    const hasPoints = Boolean(state.memberCode && session() && balance > 0);
    // A previous uncertain transaction is recovered through its own action.
    // Never make the regular transfer button clickable with zero available points.
    button.disabled = !hasPoints || Boolean(state.pending);
    button.title = state.pending
      ? '請先確認前次轉贈交易'
      : !state.loaded ? '正在確認可轉贈點數'
        : balance <= 0 ? '可用點數為 0，無法轉贈' : '';
    let pendingButton = document.getElementById('pointTransferPendingButton');
    // Keep the normal toolbar's two-button layout unchanged except while
    // recovering an already-authorized, uncertain transaction.
    if (state.pending && state.memberCode && session() && !pendingButton) {
      const actions = button.parentElement;
      if (actions?.classList.contains('active-card-actions')) {
        pendingButton = document.createElement('button');
        pendingButton.id = 'pointTransferPendingButton';
        pendingButton.type = 'button';
        pendingButton.className = 'point-transfer-open-button';
        pendingButton.textContent = '確認前次轉贈';
        pendingButton.addEventListener('click', openModal);
        actions.insertBefore(pendingButton, document.getElementById('pointTransferCopyOwnCode') || null);
      }
    }
    if (pendingButton) {
      if (!state.pending || !state.memberCode || !session()) pendingButton.remove();
      else pendingButton.disabled = state.busy;
    }
  }

  function updateModalBalance() {
    if(invalidPractice())return;
    const cardId = document.getElementById('pointTransferCard')?.value;
    const option = state.options.get(cardId);
    const balance = transferableBalance(cardId);
    const amount = document.getElementById('pointTransferAmount');
    const previousMax = amount?.max || '';
    if (amount) amount.max = state.pending ? '' : String(balance);
    const submit = document.getElementById('pointTransferSubmit');
    if (submit) submit.disabled = state.busy || Boolean(practice?.completed) || (!state.pending && balance <= 0);
    const modal = document.getElementById('pointTransferModal');
    if (modal && !modal.classList.contains('hidden') && !state.pending &&
        balance <= 0 && Number(previousMax) > 0) {
      setMessage('可用點數為 0，無法轉贈。請等待預約保留點數釋放。', true);
    }
    const summary = document.getElementById('pointTransferCardSummary');
    if (summary) summary.textContent = `${option?.title || state.activeCardTitle || '集點卡'}・可轉贈 ${balance} 點${option?.expiresOn ? `・至 ${option.expiresOn}` : ''}`;
    const hint = document.getElementById('pointTransferBalanceHint');
    if (hint) hint.textContent = `本次轉贈會從這張集點卡扣除，最多可轉贈 ${balance} 點。`;
  }

  function openModal() {
    if(invalidPractice()||practice?.completed)return;
    const modal = ensureModal();
    const cardId = state.pending?.cardId || currentCardId();
    const option = state.options.get(cardId);
    if (transferableBalance(cardId) <= 0 && !state.pending) {
      updateOpenButton();
      return;
    }

    clearReceiver();
    selectFriend(state.pending?.fromFriend === true
      ? {memberCode:state.pending.memberCode, displayName:'原收件好友'} : null);
    document.getElementById('pointTransferFriendPicker').hidden = true;
    document.getElementById('pointTransferCard').value = cardId;
    document.getElementById('pointTransferMemberCode').value = '';
    document.getElementById('pointTransferAmount').value = '';
    document.getElementById('pointTransferCardSummary').textContent =
      `${option?.title || state.activeCardTitle || '集點卡'}・可轉贈 ${transferableBalance(cardId)} 點${option?.expiresOn ? `・至 ${option.expiresOn}` : ''}`;
    document.getElementById('pointTransferBalanceHint').textContent =
      state.pending ? '待確認原交易；不會重新扣點。' : `本次轉贈會從這張集點卡扣除，最多可轉贈 ${transferableBalance(cardId)} 點。`;
    document.getElementById('pointTransferAmount').max = state.pending ? '' : String(transferableBalance(cardId));
    setMessage('');
    if (state.pending) {
      const { memberCode, amount, requestId } = state.pending;
      document.getElementById('pointTransferMemberCode').value = memberCode;
      document.getElementById('pointTransferAmount').value = String(amount);
      state.receiver = { memberCode, displayName: '原收件會員' };
      state.requestId = requestId;
      state.fingerprint = JSON.stringify([cardId, memberCode, amount]);
      renderReceiver();
      setMessage('前次交易結果尚未確認。再次確認將沿用同一交易識別，不會另建立轉贈。', true);
    }
    lockFields();
    // A closed modal may previously have had no selected card. Revalidate
    // the now-selected card before displaying the confirmation action.
    const submit = document.getElementById('pointTransferSubmit');
    if (submit) submit.disabled = state.busy || (!state.pending && transferableBalance(cardId) <= 0);
    modal.classList.remove('hidden');
    document.body.classList.add('point-transfer-modal-open');
    if(practice)setMessage('教學模式・可輸入練習會員編號 PRACTICE-RECEIVER 或選擇練習好友，不會扣除真實點數。');
    document.getElementById(state.pending ? 'pointTransferSubmit' : 'pointTransferMemberCode')?.focus();
  }

  function closeModal() {
    if(practice){stopPractice();return;}
    if (state.busy) return;
    window.MemberPanelDialog?.close(document.getElementById('pointTransferFriendPicker'));
    document.getElementById('pointTransferModal')?.classList.add('hidden');
    document.body.classList.remove('point-transfer-modal-open');
    clearReceiver();
    setMessage('');
    document.getElementById('pointTransferButton')?.focus();
  }

  async function loadOptions() {
    if (state.refreshPromise) {
      state.refreshQueued = true;
      return state.refreshPromise;
    }

    const s = session();
    if (!s) {
      updateOpenButton();
      return;
    }

    state.refreshPromise = (async () => {
      try {
        const data = await window.MemberSystem.request(s.config, 'points', s.idToken, 'points.transfer.options');
        const cards = Array.isArray(data.cards) ? data.cards : [];
        state.options = new Map(cards.map((card) => [String(card.cardId || ''), {
          cardId: String(card.cardId || ''),
          title: String(card.title || '集點卡'),
          balance: Number(card.balance || 0),
          expiresOn: String(card.expiresOn || '')
        }]));
        state.loaded = true;
        updateOpenButton();
        updateModalBalance();
      } catch (error) {
        state.options = new Map();
        state.loaded = true;
        updateOpenButton();
        updateModalBalance();
        if (!document.getElementById('pointTransferModal')?.classList.contains('hidden')) {
          setMessage(error?.message || '目前無法讀取可轉贈點數。', true);
        }
      } finally {
        state.refreshPromise = null;
        if (state.refreshQueued) {
          state.refreshQueued = false;
          void loadOptions();
        }
      }
    })();

    return state.refreshPromise;
  }

  function syncActiveCard(detail) {
    const cardId = String(detail?.cardId || '');
    const title = String(detail?.title || '');
    const stamps = Math.max(0, Number(detail?.stamps || 0));

    state.activeCardId = cardId;
    state.activeCardTitle = title;
    state.activeAvailableStamps = Number.isFinite(Number(detail?.stamps)) && detail?.stamps != null
      ? Math.max(0, Number(detail.stamps)) : null;
    state.activeTransferEligible = detail?.transferEligible !== false && Boolean(cardId);

    const current = state.options.get(cardId);
    const transferEligible = detail?.transferEligible !== false;
    if (current) {
      state.options.set(cardId, {
        ...current,
        title: title || current.title,
        balance: stamps,
        expiresOn: String(detail?.expiresOn || current.expiresOn || '')
      });
    } else if (cardId && transferEligible && stamps > 0) {
      state.options.set(cardId, {
        cardId,
        title: title || '集點卡',
        balance: stamps,
        expiresOn: String(detail?.expiresOn || '')
      });
    }
    updateOpenButton();
    updateModalBalance();

    // renderCards() is also the endpoint of the points realtime refresh path.
    // Re-fetch transfer eligibility/balance here so the transfer button never
    // requires a full-page reload after an admin grant, redemption, or transfer.
    void loadOptions();
  }

  async function lookupReceiver() {
    if (invalidPractice()||practice?.completed||state.busy||state.pending||document.getElementById('pointTransferModal')?.classList.contains('hidden')) return;
    const s = session();
    if (!s) return;
    const input = document.getElementById('pointTransferMemberCode');
    const memberCode = String(input.value || '').trim().toUpperCase();
    if (!memberCode) return setMessage('請輸入收件會員編號。', true);
    if (!/^[A-Z0-9_-]{4,40}$/.test(memberCode)) return setMessage('請輸入有效的收件會員編號。', true);
    if (memberCode === state.memberCode.toUpperCase()) return setMessage('不可轉贈給自己。', true);
    input.value = memberCode;
    clearReceiver();
    if(practice){
      if(memberCode!=='PRACTICE-RECEIVER')return setMessage('找不到練習會員，請輸入 PRACTICE-RECEIVER。',true);
      state.receiver={memberCode,displayName:'練習好友'};renderReceiver();setMessage('已確認練習收件會員，請核對點數後送出。');return;
    }
    const generation = state.receiverGeneration;
    setMessage('正在確認收件會員…');
    const finishFeedback = window.AsyncActionFeedback?.begin('正在查詢點數轉贈收件人…');
    try {
      const receiver = await window.MemberSystem.request(
        s.config,
        'points',
        s.idToken,
        'points.transfer.receiver',
        { memberCode }
      );
      if (generation !== state.receiverGeneration) return;
      state.receiver = receiver;
      renderReceiver();
      setMessage('已確認收件會員，請核對後再送出。');
    } catch (error) {
      if (generation !== state.receiverGeneration) return;
      state.receiver = null;
      renderReceiver();
      setMessage(error?.message || '目前無法確認收件會員。', true);
    } finally { finishFeedback?.(); }
  }

  async function submitTransfer(event) {
    event.preventDefault();
    if (invalidPractice()||practice?.completed||state.busy||document.getElementById('pointTransferModal')?.classList.contains('hidden')) return;

    const s = session();
    if (!s) return;

    const cardId = String(document.getElementById('pointTransferCard').value || '');
    const option = state.options.get(cardId);
    const memberCode = String(document.getElementById('pointTransferMemberCode').value || '').trim().toUpperCase();
    const amount = Number(document.getElementById('pointTransferAmount').value);

    if (!option && !state.pending) return setMessage('這張集點卡目前無法轉贈。', true);
    if (!state.receiver || state.receiver.memberCode !== memberCode) return setMessage('請先確認收件會員。', true);
    if (!Number.isSafeInteger(amount) || amount <= 0) return setMessage('請輸入大於 0 的整數點數。', true);
    if (!state.pending && amount > transferableBalance(cardId)) return setMessage('轉贈點數不可超過目前可用點數。', true);

    if(practice){
      if(cardId!==practice.cardId||memberCode!=='PRACTICE-RECEIVER')return setMessage('請使用本次練習集點卡與收件好友。',true);
      if(!window.confirm(`教學模式：確定模擬從「${option?.title||'集點卡'}」轉贈 ${amount} 點給 ${state.receiver.displayName} 嗎？`))return;
      if(invalidPractice())return;
      practice.completed=true;setMessage(`模擬轉贈完成。練習剩餘 ${practice.balance-amount} 點，沒有扣除真實點數。`);
      document.getElementById('pointTransferSubmit').disabled=true;return;
    }
    const fingerprint = JSON.stringify([cardId, memberCode, amount]);
    if (state.fingerprint !== fingerprint) {
      state.requestId = newRequestId();
      state.fingerprint = fingerprint;
    }

    if (!window.confirm(`確定從「${option?.title || '原集點卡'}」轉贈 ${amount} 點給 ${recipientLabel()}嗎？`)) return;
    savePending({ cardId, memberCode, amount, requestId: state.requestId, fromFriend:Boolean(state.selectedFriend) });

    state.busy = true;
    updateOpenButton();
    const submit = document.getElementById('pointTransferSubmit');
    const close = document.getElementById('pointTransferClose');
    submit.disabled = true;
    close.disabled = true;
    const fields = ['pointTransferMemberCode', 'pointTransferAmount', 'pointTransferLookup', 'pointTransferChooseFriend', 'pointTransferUseFriend'].map((id) => document.getElementById(id));
    fields.forEach((field) => { if (field) field.disabled = true; });
    setMessage('正在安全轉贈點數…');
    const finishFeedback = window.AsyncActionFeedback?.begin('正在安全轉贈點數並更新餘額…');

    try {
      const result = await window.MemberSystem.request(
        s.config,
        'points',
        s.idToken,
        'points.transfer.create',
        { cardId, memberCode, amount, requestId: state.requestId }
      );
      setMessage(`轉贈完成。交易編號 ${result.transferId}，目前剩餘 ${result.senderBalance} 點。`);
      const latestBalance = Number(result.senderBalance);
      if (option && Number.isFinite(latestBalance) && latestBalance >= 0) {
        state.options.set(cardId, { ...option, balance: latestBalance });
      }
      savePending(null);
      state.requestId = '';
      state.fingerprint = '';
      state.receiver = null;
      renderReceiver();
      document.getElementById('pointTransferAmount').value = '';
      window.dispatchEvent(new CustomEvent('pointcard:transfer-completed', { detail: { cardId, senderBalance: Number(result.senderBalance || 0) } }));
      const refresh = window.PointCardClient && typeof window.PointCardClient.refresh === 'function'
        ? window.PointCardClient.refresh()
        : Promise.resolve();
      await Promise.allSettled([refresh, loadOptions()]);
    } catch (error) {
      const status = Number(error?.status || 0);
      if (status >= 400 && status < 500 && error?.code !== 'API_RESPONSE_UNCERTAIN') savePending(null);
      setMessage(
        (state.pending && (error?.code === 'API_RESPONSE_UNCERTAIN' || status >= 500 || status === 0))
          ? '結果尚未確認；請保持相同內容再次按「確認轉贈」，系統會沿用同一操作識別，不會重複扣點。'
          : (error?.message || '點數轉贈失敗。'),
        true
      );
    } finally {
      finishFeedback?.();
      state.busy = false;
      updateOpenButton();
      submit.disabled = !state.pending && transferableBalance(cardId) <= 0;
      close.disabled = false;
      fields.forEach((field) => { if (field) field.disabled = false; });
      lockFields();
    }
  }

  function bind() {
    ensureModal();
    const openButton = document.getElementById('pointTransferButton');
    if (openButton && !openButton.dataset.bound) {
      openButton.dataset.bound = 'true';
      openButton.addEventListener('click', openModal);
    }
    const copyButton = document.getElementById('pointTransferCopyOwnCode');
    if (copyButton && !copyButton.dataset.bound) {
      copyButton.dataset.bound = 'true';
      copyButton.addEventListener('click', async () => {
        if (!state.memberCode || !session()) return;
        if (practice) return;
        let copied = false;
        try {
          if (typeof navigator.clipboard?.writeText === 'function') {
            await navigator.clipboard.writeText(state.memberCode);
            copied = true;
          }
        } catch (_) { /* Fall back to selectable text. */ }
        if (!copied) {
          const buffer = document.createElement('textarea');
          buffer.value = state.memberCode;
          buffer.className = 'friend-copy-buffer';
          document.body.append(buffer); buffer.select();
          try { copied = document.execCommand?.('copy') === true; } catch (_) { /* Report failure. */ }
          buffer.remove();
        }
        copyButton.textContent = copied ? '會員編號已複製' : '複製失敗，請手動輸入';
      });
    }
    updateOpenButton();
    updateOwnMemberCode();
  }

  window.addEventListener('member:access-ended', (event) => {
    stopPractice();
    state.receiverGeneration += 1;
    state.receiver = null;
    state.selectedFriend = null;
    state.friendGeneration++;
    window.MemberPanelDialog?.close(document.getElementById('pointTransferFriendPicker'));
    if (event.detail?.code === 'MEMBER_REMOVED') savePending(null);
    state.memberCode = '';
    state.activeAvailableStamps = null;
    state.activeTransferEligible = false;
    updateOpenButton();
    updateOwnMemberCode();
    document.getElementById('pointTransferModal')?.classList.add('hidden');
    document.body.classList.remove('point-transfer-modal-open');
  });

  window.addEventListener('pointcard:active-changed', (event) => {
    syncActiveCard(event?.detail);
  });

  window.addEventListener('user-tour:ready', (event) => {
    if (event?.detail?.surface !== 'points') return;
    const nextCode = String(event?.detail?.profile?.memberCode || '').trim();
    if (nextCode !== state.memberCode) {
      stopPractice();
        window.MemberPanelDialog?.close(document.getElementById('pointTransferFriendPicker'));
        state.receiverGeneration++; state.receiver = null; state.selectedFriend = null;
      state.memberCode = nextCode;
      restorePending();
    }
    bind();
    updateOwnMemberCode();
    void loadOptions();
  });

  window.addEventListener('pageshow', () => {
    bind();
    if (!document.getElementById('pointsView')?.classList.contains('hidden')) void loadOptions();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!document.getElementById('pointsView')?.classList.contains('hidden')) void loadOptions();
  });

  {
     window.NativePointTransferPractice=Object.freeze({practiceStep,start:startPractice,stop:stopPractice,active:()=>Boolean(practice),canEnter:()=>!state.pending&&!state.busy&&Boolean(document.getElementById('pointTransferModal')?.classList.contains('hidden'))});
    for(const type of ['business:features-changed','pagehide'])window.addEventListener(type,stopPractice);
  }
  window.addEventListener('online', () => {
    if (!document.getElementById('pointsView')?.classList.contains('hidden')) void loadOptions();
  });
})();
