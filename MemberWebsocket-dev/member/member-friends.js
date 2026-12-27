(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const dialog = byId('memberFriendsModal');
  const actions = byId('memberPassActions');
  if (!dialog || !actions) return;

  const title = byId('memberFriendsTitle');
  const form = byId('friendAddForm');
  const input = byId('friendLookupCode');
  const lookup = byId('friendLookupSubmit');
  const confirm = byId('confirmFriendRequest');
  const status = byId('friendStatus');
  const list = byId('memberFriendList');
  const listStatus = byId('memberFriendListStatus');
  const retry = byId('memberFriendListRetry');
  const rewardHint = byId('friendAutoRewardHint');
  const labels = Object.freeze({ accept:'接受', remove:'移除', block:'封鎖' });
  const trigger = document.createElement('button');
  trigger.id = 'openMemberFriends';
  trigger.type = 'button';
  trigger.className = 'member-referral-trigger hidden';
  trigger.textContent = '好友';
  trigger.hidden = true;
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-controls',dialog.id);
  actions.append(trigger);

  let active = null;
  let generation = 0;
  let pending = '';
  let busy = false;
  let practice = null;
  let suppressPracticeCloseFocus = false;
  const practiceValid = () => Boolean(practice&&active&&practice.scope===active.scope&&practice.scope===scope(session())&&practice.scopeValid()&&!document.body.hasAttribute('data-member-idle-locked'));
  function startPractice(scopeValid){
    if(practice||dialog.open||busy||trigger.hidden||!validSession()||typeof scopeValid!=='function'||!scopeValid()||document.body.hasAttribute('data-member-idle-locked'))return false;
    practice={scope:active.scope,scopeValid,rows:[
      {memberCode:'PRACTICE-IN',displayName:'練習好友（收到邀請）',status:'pending',incoming:true},
      {memberCode:'PRACTICE-EXISTING',displayName:'練習好友（已加入）',status:'accepted'}
    ]};return true;
  }
  function stopPractice(){if(!practice)return;
    // The native dialog emits close asynchronously. A whole-page tutorial
    // exit restores the tutorial opener, not the child dialog's opener.
    if(dialog.open&&window.NativePagePractice?.active?.())suppressPracticeCloseFocus=true;
    practice=null;hide();window.NativePagePractice?.refresh?.();}
  function practiceRequest(operation,code){
    if(!practiceValid()){stopPractice();throw Error('教學已結束。');}
    if(operation==='list')return {friends:practice.rows.map(row=>({...row}))};
    const existing=practice.rows.find(row=>row.memberCode===code);
    if(operation==='lookup'){
      if(code!=='PRACTICE-NEW')throw Error('找不到這位會員。請使用練習會員編號 PRACTICE-NEW。');
      return {memberCode:code,displayName:'練習好友'};
    }
    if(operation==='request'&&code==='PRACTICE-NEW'){
      if(!existing)practice.rows.push({memberCode:code,displayName:'練習好友',status:'pending',incoming:false});
      return {status:existing?.status||'pending',alreadyApplied:Boolean(existing)};
    }
    if(!existing)throw Error('目前沒有這筆練習好友資料。');
    if(operation==='accept'&&existing.status==='pending'&&existing.incoming===true){existing.status='accepted';existing.incoming=false;return {status:'accepted'};}
    if(operation==='block'&&existing.status!=='blocked'){existing.status='blocked';existing.incoming=false;return {status:'blocked'};}
    if(operation==='remove'){practice.rows=practice.rows.filter(row=>row!==existing);return {status:'removed'};}
    throw Error('目前不能執行這項練習操作。');
  }
  const session = () => window.MemberSystem?.getSession?.('member');
  const scope = s => JSON.stringify([s?.idToken || '',s?.config?.business || '',
    window.BusinessContext?.slug || '',window.BusinessContext?.generation || 0]);
  const setBusy = value => {
    busy = value;
    input.disabled = lookup.disabled = confirm.disabled = value;
    if (retry) retry.disabled = value;
    for (const button of list.querySelectorAll('button')) button.disabled = value;
  };
  const clearSearch = () => {
    pending = '';
    confirm.hidden = true;
  };
  function clear() {
    generation++;
    setBusy(false);
    clearSearch();
    input.value = status.textContent = listStatus.textContent = '';
    list.replaceChildren();
    if (retry) retry.hidden = true;
  }
  function hide() {
    if (dialog.open) dialog.close();
    clear();
  }
  function validSession() {
    const s = session();
    if (!active || !s?.idToken || scope(s) !== active.scope || practice&&!practiceValid()) return null;
    return s;
  }
  async function request(s, operation, code) {
    if(practice)return practiceRequest(operation,code);
    return await window.MemberSystem.request(s.config,'member',s.idToken,'member.friend.'+operation,
      code ? {memberCode:code} : undefined);
  }
  const codeFor = value => {
    const code = String(value ?? '').trim().toUpperCase();
    return /^[A-Z0-9_-]{4,40}$/.test(code) ? code : '';
  };
  function render(rows) {
    const items = [];
    const priority = row => row.status==='pending' && row.incoming===true ? 0
      : row.status==='pending' ? 1 : row.status==='accepted' ? 2 : 3;
    const ordered = Array.isArray(rows) ? rows.filter(Boolean).sort((a,b)=>priority(a)-priority(b)) : [];
    for (const row of ordered) {
      const code = codeFor(row.memberCode);
      if (!code || !['accepted','pending','blocked'].includes(row.status)) continue;
      const item = document.createElement('li');
      const name = document.createElement('strong');
      const codeLabel = document.createElement('span');
      const stateLabel = document.createElement('span');
      const state = row.status==='accepted' ? '已加好友' : row.status==='blocked' ? '已封鎖'
        : row.incoming===true ? '收到好友邀請' : '等待對方接受';
      name.textContent = row.displayName || '會員';
      codeLabel.className = 'member-friend-code';
      codeLabel.textContent = code;
      stateLabel.className = 'member-friend-state';
      stateLabel.textContent = state;
      item.append(name,stateLabel,codeLabel);
      const buttons = document.createElement('div');
      buttons.className = 'member-friend-actions';
      // Blocked relationships are returned only to the member who blocked.
      const ops = row.status==='blocked' ? ['remove']
        : row.status==='pending' && row.incoming===true ? ['accept','remove','block'] : ['remove','block'];
      for (const operation of ops) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'member-referral-trigger';
        button.dataset.operation = operation; button.dataset.memberCode = code;
        button.textContent = operation==='remove' && row.status==='blocked' ? '解除封鎖'
          : row.status==='pending' && operation==='remove'
            ? row.incoming===true ? '拒絕' : '取消邀請' : labels[operation];
        buttons.append(button);
      }
      item.append(buttons);
      items.push(item);
    }
    list.replaceChildren(...items);
    listStatus.textContent = practice?'教學模式・練習會員編號：PRACTICE-NEW。所有好友操作皆為模擬。':items.length ? '' : '目前沒有好友或待處理的邀請。';
  }
  async function refresh(s, current) {
    if (retry) retry.hidden = true;
    listStatus.textContent = '正在載入好友…';
    try {
      const result = await request(s,'list');
      if (current()) render(result?.friends);
    } catch {
      if (current()) {
        listStatus.textContent = retry ? '暫時無法載入好友。' : '無法載入好友，請關閉後再開啟重試。';
        if (retry) retry.hidden = false;
      }
    }
  }
  async function perform(work) {
    if (busy || !dialog.open) return;
    if(practice&&!practiceValid()){stopPractice();return;}
    const s = validSession();
    if (!s) { hide(); trigger.hidden=true; return; }
    const run = generation;
    const previousFocus = document.activeElement;
    const current = () => run===generation && dialog.open && Boolean(validSession());
    let nextFocus;
    setBusy(true);
    try { nextFocus = await work(s,current); }
    catch (error) { if (current()) status.textContent = error?.message || '暫時無法完成操作，請稍後重試。'; }
    finally {
      if (run===generation) {
        setBusy(false);
        const focused = document.activeElement;
        if (nextFocus && current() && (focused===document.body || focused===dialog || focused===previousFocus)) {
          nextFocus.focus();
        }
      }
    }
  }
  async function mutate(operation, code) {
    return await perform(async (s,current) => {
      const result = await request(s,operation,code);
      if (!current()) return;
      clearSearch();
      input.value = '';
      status.textContent = operation==='request'
        ? result?.status==='accepted' ? '已是好友。' : result?.alreadyApplied ? '已送出邀請，等待對方接受。' : '邀請已送出，等待對方接受。'
        : operation==='accept' ? '已加入好友。' : operation==='block' ? '已封鎖。' : '已更新好友關係。';
      await refresh(s,current);
    });
  }
  form.addEventListener('submit',event => {
    event.preventDefault();
    if (busy || !dialog.open) return;
    const code = codeFor(input.value);
    clearSearch();
    if (!code) { status.textContent='請輸入有效的會員編號。'; return; }
    if (active?.ownCodes.includes(code)) { status.textContent='不可加入自己為好友。'; return; }
    void perform(async (s,current) => {
      status.textContent='正在查找好友…';
      const found = await request(s,'lookup',code);
      if (!current()) return;
      pending = codeFor(found?.memberCode);
      if (!pending) throw new Error('找不到這位會員。');
      status.textContent = '找到 ' + (found?.displayName || '會員') + ' · ' + pending + '。送出邀請後，需等待對方接受。';
      confirm.hidden = false;
      return confirm;
    });
  });
  input.addEventListener('input',()=>{clearSearch();status.textContent='';});
  confirm.addEventListener('click',()=>{if(pending)void mutate('request',pending);});
  retry?.addEventListener('click',()=>{void perform(refresh);});
  list.addEventListener('click',event=>{
    const button = event.target.closest('button[data-operation]');
    if (button) void mutate(button.dataset.operation,button.dataset.memberCode);
  });
  trigger.addEventListener('click',()=>{
    if(practice&&!practiceValid()){stopPractice();return;}
    if (trigger.hidden || dialog.open || !validSession()) return;
    window.MemberReferral?.close();
    clear();
    dialog.showModal();
    title.focus();
    void perform(refresh);
  });
  dialog.addEventListener('close',()=>{
    const suppressFocus=suppressPracticeCloseFocus;suppressPracticeCloseFocus=false;
    if (dialog.open) return;
    practice=null;clear();window.NativePagePractice?.refresh?.();
    if (!suppressFocus&&!trigger.hidden && validSession()) trigger.focus();
  });
  window.addEventListener('member-profile-ready',event=>{
    const profile = event.detail?.profile;
    const s = session();
    const ready = Boolean(profile?.lineUserId && s?.idToken && s.config?.business
      && !profile.membershipRequired && profile.profileComplete !== false
      && (!profile.status || profile.status==='active'));
    const next = ready ? {person:profile.lineUserId,scope:scope(s),
      ownCodes:[codeFor(profile.memberCode),codeFor(profile.inviteCode)]} : null;
    if (active?.person!==next?.person || active?.scope!==next?.scope){practice=null;hide();}
    active = next;
    if (rewardHint) rewardHint.hidden = !ready || profile.referralRewardsEnabled === false ||
      window.BusinessContext?.allows?.('events') === false;
    trigger.classList.toggle('hidden',!ready);
    trigger.hidden = !ready;
  });
  window.addEventListener('pagehide',()=>{practice=null;hide();});
  {
     window.MemberNativeFriendsPractice=Object.freeze({start:startPractice,stop:stopPractice,active:()=>Boolean(practice),canEnter:()=>!busy&&!dialog.open});
    for(const event of ['member:access-ended','business:features-changed'])window.addEventListener(event,stopPractice);
  }
})();
