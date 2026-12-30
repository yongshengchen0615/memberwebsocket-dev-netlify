(() => {
  'use strict';

  const state = {
    profile: null,
    profileContext: '',
    referralRequestId: '',
    binding: false,
    bound: false,
    joinSubmitted: false,
    generation: 0,
    previewCode: '',
    previewMemberCode: '',
  };
  let openLegacyReferral = () => {};
  function requestId(prefix) {
    const value = window.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(36).slice(2);
    return prefix + '-' + value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  }

  function watchJoinSubmit() {
    const form = document.getElementById('profileForm');
    if (!form || form.dataset.memberGrowthBound === 'true') return;
    form.dataset.memberGrowthBound = 'true';
    form.addEventListener('submit', () => {
      // Practice shares this form. A later profile sync must not send a real LINE message,
      // even if requestSubmit() fires after access ended and disabled the join button.
      if (window.MemberNativeSignupTutorial?.active?.() || document.getElementById('saveProfileButton')?.disabled) return;
      state.joinSubmitted = true;
    }, true);
  }

  function showReferralStatus(message, error = false, kind = 'info') {
    const status = document.getElementById('memberReferralStatus');
    if (!status) return;
    status.textContent = String(message || '');
    status.classList.toggle('hidden', !message);
    status.classList.toggle('error', Boolean(error));
    status.classList.toggle('success', Boolean(message) && !error && kind === 'success');
    status.dataset.state = error ? 'error' : kind;
  }


  function parseReferralValue(raw) {
    const text = String(raw || '').trim();
    if (!text) throw new Error('請輸入對方的會員編號。');
    let candidate = text;
    let legacyInviteCode = false;

    const pickFromUrl = (url) => {
      if (url.origin !== location.origin) throw new Error('邀請優惠連結不是本站連結。');
      const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
      if (hash.get('reward')) return { value: hash.get('reward'), legacy: false };
      if (hash.get('invite')) return { value: hash.get('invite'), legacy: true };
      if (url.searchParams.get('invite')) return { value: url.searchParams.get('invite'), legacy: true };
      return { value: '', legacy: false };
    };

    if (/^https?:\/\//i.test(text)) {
      try {
        const parsed = pickFromUrl(new URL(text));
        candidate = parsed.value;
        legacyInviteCode = parsed.legacy;
      } catch (error) {
        if (error?.message === '邀請優惠連結不是本站連結。') throw error;
        throw new Error('邀請優惠連結格式不正確。');
      }
    } else if (text.startsWith('#')) {
      const hash = new URLSearchParams(text.slice(1));
      if (hash.get('reward')) candidate = hash.get('reward');
      else if (hash.get('invite')) { candidate = hash.get('invite'); legacyInviteCode = true; }
      else candidate = '';
    }

    try { candidate = decodeURIComponent(candidate); } catch (_) { /* keep raw candidate */ }
    candidate = String(candidate || '').trim().toUpperCase();
    if (legacyInviteCode && /^[A-F0-9]{10}$/.test(candidate)) return { inviteCode: candidate };
    if (/^[A-Z0-9_-]{4,40}$/.test(candidate)) return { memberCode: candidate };
    throw new Error('請輸入有效的被邀請者會員編號。');
  }

  function referralShareUrl() {
    const code = String(state.profile?.memberCode || '').trim().toUpperCase();
    if (!code) return '';
    const url = new URL('../member/', location.href);
    url.hash = 'reward=' + encodeURIComponent(code);
    return url.href;
  }

  async function copyReferralLink() {
    const url = referralShareUrl();
    if (!url) { showReferralStatus('會員編號仍在同步，請稍後再試。', true); return; }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(url);
      showReferralStatus('邀請優惠連結已複製。', false, 'success');
    } catch (_) {
      const field = document.createElement('textarea');
      field.value = url;
      field.className = 'friend-copy-buffer';
      document.getElementById('memberReferralModal')?.append(field);
      field.select();
      let copied = false;
      try { copied = document.execCommand?.('copy') === true; } catch (_) { /* report below */ }
      field.remove();
      showReferralStatus(copied ? '邀請優惠連結已複製。' : '無法複製邀請優惠連結，請稍後再試。', !copied, copied ? 'success' : 'error');
    }
  }

  async function shareReferralLink() {
    const url = referralShareUrl();
    if (!url) return;
    if (!navigator.share) { await copyReferralLink(); return; }
    try {
      await navigator.share({ title: '邀請優惠', url });
      showReferralStatus('邀請優惠連結已分享。', false, 'success');
    } catch (error) {
      if (error?.name !== 'AbortError') showReferralStatus('分享暫時無法使用，請改用複製邀請優惠連結。', true);
    }
  }
  function ensureReferralUi() {
    const pass = document.getElementById('memberPass');
    if (!pass) return null;
    const actions = document.getElementById('memberPassActions') || pass;

    if (!document.getElementById('copyMemberIdentityCode')) {
      const copy = document.createElement('button');
      copy.id = 'copyMemberIdentityCode'; copy.type = 'button';
      copy.className = 'member-referral-trigger'; copy.textContent = '複製會員編號';
      const feedback = document.createElement('span');
      feedback.id = 'memberCodeCopyStatus'; feedback.setAttribute('role', 'status');
      feedback.setAttribute('aria-live', 'polite');
      actions.prepend(feedback);
      actions.prepend(copy);
      copy.addEventListener('click', async () => {
        const code = String(state.profile?.memberCode || '').trim().toUpperCase();
        if (!code || copy.disabled) return;
        let copied = false;
        try {
          if (typeof navigator.clipboard?.writeText === 'function') {
            await navigator.clipboard.writeText(code);
            copied = true;
          }
        } catch (_) { /* Try the selectable text fallback. */ }
        if (!copied) {
          const buffer = document.createElement('textarea');
          buffer.value = code; buffer.className = 'friend-copy-buffer';
          document.body.append(buffer); buffer.select();
          try { copied = document.execCommand?.('copy') === true; } catch (_) { /* Report failure. */ }
          buffer.remove();
        }
        feedback.textContent = copied ? '會員編號已複製' : '無法複製，請手動輸入會員編號';
      });
    }

    let modal = document.getElementById('memberReferralModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'memberReferralModal';
    modal.className = 'member-referral-modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'memberReferralTitle');
    modal.setAttribute('aria-describedby', 'memberReferralDescription');

    const dialog = document.createElement('section');
    dialog.className = 'member-referral-dialog';

    const heading = document.createElement('div');
    heading.className = 'member-referral-heading';
    const headingCopy = document.createElement('div');
    const kicker = document.createElement('p');
    kicker.className = 'kicker';
    kicker.textContent = 'Referral rewards';
    const title = document.createElement('h2');
    title.id = 'memberReferralTitle';
    title.textContent = '邀請優惠';
    headingCopy.append(kicker, title);
    const close = document.createElement('button');
    close.id = 'closeMemberReferral';
    close.type = 'button';
    close.className = 'member-referral-close';
    close.setAttribute('aria-label', '關閉邀請優惠');
    close.textContent = '×';
    heading.append(headingCopy, close);

    const description = document.createElement('p');
    description.id = 'memberReferralDescription';
    description.className = 'member-referral-description';
    description.textContent = '輸入被邀請者的會員編號，確認後領取優惠票券。';

    const bind = document.createElement('form');
    bind.id = 'memberReferralForm';
    bind.className = 'member-referral-section member-referral-bind';
    bind.noValidate = true;
    const bindTitle = document.createElement('strong');
    bindTitle.textContent = '領取好友邀請優惠';
    const bindLabel = document.createElement('label');
    bindLabel.setAttribute('for', 'memberReferralInviteCode');
    bindLabel.textContent = '被邀請者的會員編號';
    const input = document.createElement('input');
    input.id = 'memberReferralInviteCode';
    input.type = 'text';
    input.maxLength = 40;
    input.autocomplete = 'off';
    input.inputMode = 'text';
    input.placeholder = '請輸入對方的會員編號';
    input.setAttribute('aria-describedby', 'memberReferralBindHelp');
    const help = document.createElement('small');
    help.id = 'memberReferralBindHelp';
    help.textContent = '由邀請者本人操作：輸入被邀請者的會員編號。每成功邀請一位不同會員可獲得 1 張優惠票券；同一位被邀請者僅能登記一次。';
    const submit = document.createElement('button');
    submit.id = 'bindMemberReferral';
    submit.type = 'submit';
    submit.className = 'button button-dark';
    submit.textContent = '確認邀請並領取票券';
    submit.disabled = true;
    const status = document.createElement('p');
    status.id = 'memberReferralStatus';
    status.className = 'member-growth-status hidden';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    bind.append(bindTitle, bindLabel, input, help, submit, status);

    dialog.append(heading, description, bind);
    modal.append(dialog);
    document.body.append(modal);

    const shell = document.querySelector('.app-shell');
    let previousInert = null;
    const closeModal = () => {
      if (modal.classList.contains('hidden')) return;
      if (shell && previousInert !== null) { shell.inert = previousInert; previousInert = null; }
      modal.classList.add('hidden');
      window.dispatchEvent(new Event('member-referral:closed'));
      const friends = document.getElementById('openMemberFriends');
      const target = friends && !friends.hidden ? friends : document.getElementById('copyMemberIdentityCode');
      target?.focus({ preventScroll: true });
    };
    openLegacyReferral = () => {
      if (!state.profileContext || state.profile?.referralRewardsEnabled === false || !modal.classList.contains('hidden')) return;
      if (shell && previousInert === null) { previousInert = shell.inert; shell.inert = true; }
      renderInviteCode(state.profile);
      showReferralStatus('');
      modal.classList.remove('hidden');
      window.requestAnimationFrame(() => {
        if (modal.classList.contains('hidden')) return;
        modal.tabIndex = -1;
        modal.focus({ preventScroll: true });
        window.dispatchEvent(new Event('member-referral:opened'));
      });
    };

    close.addEventListener('click', closeModal);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });
    document.addEventListener('keydown', (event) => {
      if (modal.classList.contains('hidden') || window.MemberPanelDialog?.isOpen()) return;
      if (event.key === 'Escape') { event.preventDefault(); closeModal(); }
      if (event.key === 'Tab') {
        const items = Array.from(modal.querySelectorAll('button:not(:disabled),input:not(:disabled),a[href],[tabindex="0"]')).filter(item => item.getClientRects().length && !item.closest('[hidden]'));
        const first = items[0], last = items.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === modal || document.activeElement === last || !modal.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
      }
    });

    input.addEventListener('input', () => {
      if (!state.binding) state.referralRequestId = '';
      submit.disabled = state.binding || !input.value.trim();
      showReferralStatus('');
    });

    bind.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.binding || state.profile?.referralRewardsEnabled === false) return;

      let referral;
      try { referral = parseReferralValue(input.value); }
      catch (error) { showReferralStatus(error?.message || '邀請優惠資料格式不正確。', true); return; }

      const ownInvite = String(state.profile?.inviteCode || '').trim().toUpperCase();
      const ownMember = String(state.profile?.memberCode || '').trim().toUpperCase();
      if ((referral.inviteCode && referral.inviteCode === ownInvite) || (referral.memberCode && referral.memberCode === ownMember)) {
        showReferralStatus('不可使用自己的邀請優惠碼或會員編號。', true);
        return;
      }

      const session = window.MemberSystem?.getSession?.('member');
      if (!session) {
        showReferralStatus('登入狀態已失效，請重新整理後再試。', true);
        return;
      }

      state.binding = true;
      const current = state.generation;
      state.referralRequestId = state.referralRequestId || requestId('ref');
      input.disabled = true;
      submit.disabled = true;
      submit.textContent = '綁定中…';
      const finishFeedback=window.AsyncActionFeedback?.begin('正在確認邀請並發放獎勵…');
      showReferralStatus('正在確認邀請優惠與獎勵票券…');

      try {
        const result = await window.MemberSystem.request(
          session.config,
          'member',
          session.idToken,
          'member.referral.bind',
          { ...referral, requestId: state.referralRequestId }
        );
        if (current !== state.generation) return;
        state.referralRequestId = '';
        const expires = result?.rewardExpiresOn
          ? '，票券效期至 ' + window.MemberSystem.formatDate(result.rewardExpiresOn)
          : '';
        showReferralStatus(
          result?.alreadyApplied
            ? '這位會員已由你成功邀請，你的好友優惠票券已發放' + expires + '。'
            : '邀請成功！你已獲得 1 張好友優惠票券，可再邀請其他會員累積更多票券' + expires + '。',
          false,
          'success'
        );
        submit.textContent = '確認邀請並領取票券';
        input.value = '';
        submit.disabled = true;
      } catch (error) {
        if (current !== state.generation) return;
        submit.disabled = false;
        submit.textContent = '確認邀請並領取票券';
        showReferralStatus(error?.code === 'REFERRAL_REWARD_UNAVAILABLE' ? '管理員尚未設定好友邀請票券。' : (error?.message || '邀請優惠暫時無法完成，請稍後再試。'), true);
      } finally {
        finishFeedback?.();
        if (current === state.generation) {
          state.binding = false;
          input.disabled = false;
          submit.disabled = !input.value.trim();
        }
      }
    });

    window.dispatchEvent(new Event('member-referral:ui-ready'));
    return modal;
  }

  function renderInviteCode(profile) {
    ensureReferralUi();
    const code = String(profile?.memberCode || '').trim().toUpperCase();
    const copyButton = document.getElementById('copyMemberIdentityCode');
    if (copyButton) copyButton.disabled = !code;
    const feedback = document.getElementById('memberCodeCopyStatus');
    if (feedback) feedback.textContent = '';

  }

  async function sendJoinCompletionMessage() {
    if (!state.joinSubmitted) return;
    state.joinSubmitted = false;

    // BusinessContext sets config.brandName from the merchant's configured siteTitle.
    const configuredHeading = window.MemberSystem?.getSession?.('member')?.config?.brandName;
    const pageHeading = String(document.title || '').replace(/\s*｜\s*會員卡\s*$/, '');
    const heading = Array.from(String(configuredHeading || pageHeading || '會員系統')
      .replace(/\s+/g, ' ').trim()).slice(0, 60).join('') || '會員系統';
    const message = `我已完成 ${heading} 會員註冊`;
    try {
      if (!window.liff || typeof window.liff.sendMessages !== 'function' || !window.liff.isInClient?.()) return;
      const context = typeof window.liff.getContext === 'function' ? window.liff.getContext() : null;
      if (!context || context.type !== 'utou') return;
      await window.liff.sendMessages([{ type: 'text', text: message }]);
    } catch (error) {
      console.warn('automatic membership completion LINE message failed', error);
    }
  }

  function bindReceivedBookings() {
    const root = document.getElementById('memberReceivedBookingHistory');
    if (!root) return;
    const list = document.getElementById('memberReceivedBookingList');
    const status = document.getElementById('memberReceivedBookingStatus');
    let generation = 0;
    let accepted = '';
    let loading = false;
    let loaded = false;
    const scope = () => {
      const session = window.MemberSystem?.getSession?.('member');
      return JSON.stringify([session?.idToken || '', session?.config?.business || '',
        window.BusinessContext?.slug || '', window.BusinessContext?.generation || 0]);
    };
    function clear() {
      generation++;
      loading = loaded = false;
      root.open = false;
      status.textContent = '';
      list.replaceChildren();
    }
    window.addEventListener('member-profile-ready', (event) => {
      const profile = event.detail?.profile;
      const ready = profile?.lineUserId && !profile.membershipRequired && profile.profileComplete !== false
        && (!profile.status || profile.status === 'active');
      const next = ready ? JSON.stringify([profile.lineUserId, scope()]) : '';
      if (accepted !== next) clear();
      accepted = next;
      root.hidden = !ready;
    });
    window.addEventListener('pagehide', clear);
    root.addEventListener('toggle', async () => {
      const session = window.MemberSystem?.getSession?.('member');
      if (!root.open || root.hidden || !accepted || loading || loaded || !session?.idToken) return;
      const started = scope();
      if (JSON.parse(accepted)[1] !== started) { clear(); root.hidden = true; return; }
      const current = ++generation;
      const stillCurrent = () => current === generation && scope() === started;
      loading = true;
      status.textContent = '正在載入預約紀錄…';
      try {
        const result = await window.MemberSystem.request(session.config, 'member', session.idToken, 'member.received-bookings.list');
        if (!stillCurrent()) return;
        const rows = Array.isArray(result?.bookings) ? result.bookings : [];
        list.replaceChildren(...rows.map(row => {
          const item = document.createElement('li');
          // This projection provides labels only. "未成立" covers multiple outcomes.
          if (row.statusLabel === '待確認') item.dataset.bookingTone = 'pending';
          item.textContent = [row.bookingDate, row.startTime].filter(Boolean).join('　');
          if (row.statusLabel) {
            const label = document.createElement('strong');
            label.className = 'member-booking-status';
            label.textContent = row.statusLabel;
            item.append(item.textContent ? '　' : '', label);
          }
          return item;
        }));
        loaded = true;
        status.textContent = rows.length ? '' : '目前沒有過往受預約紀錄。';
      } catch (_) {
        if (stillCurrent()) status.textContent = '目前無法載入預約紀錄，請收合後再展開重試。';
      } finally {
        if (current === generation) loading = false;
      }
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    watchJoinSubmit();
    ensureReferralUi();
    bindReceivedBookings();
  });

  window.addEventListener('member-profile-ready', (event) => {
    const next = event?.detail?.profile || {};
    const search = new URLSearchParams(location.search);
    const business = window.MemberSystem?.getSession?.('member')?.config?.business
      || window.BusinessContext?.slug || search.get('business') || '';
    const active = Boolean(next.lineUserId && !next.membershipRequired && next.profileComplete !== false
      && (!next.status || next.status === 'active'));
    const context = active ? business + ':' + next.lineUserId : '';
    const enabled = next.referralRewardsEnabled !== false;
    const changed = state.profileContext !== context || (state.profile?.referralRewardsEnabled !== false) !== enabled;
    state.profileContext = context;
    if (changed) {
      state.generation++;
      state.binding = false;
      state.bound = false;
      state.referralRequestId = '';
      document.getElementById('closeMemberReferral')?.click();
      const input = document.getElementById('memberReferralInviteCode');
      if (input) { input.value = ''; input.disabled = false; }
      const submit = document.getElementById('bindMemberReferral');
      if (submit) { submit.disabled = true; submit.textContent = '確認邀請並領取票券'; }
    }
    state.profile = next;
    renderInviteCode(state.profile);
    if (active && changed && enabled) {
      const hash = new URLSearchParams((location.hash || '').slice(1));
      const reward = hash.get('reward');
      const legacyInvite = hash.get('invite') || search.get('invite');
      const incoming = reward || (legacyInvite ? '#invite=' + encodeURIComponent(legacyInvite) : '');
      if (incoming) window.MemberReferral.openFromLink(incoming);
    }
    void sendJoinCompletionMessage();
  });
  window.MemberReferral = {
    ensureUi: ensureReferralUi,
    // Compatibility for explicit links already shared; ordinary membership
    // uses the friend center and does not show a manual reward shortcut.
    openFromLink: (value) => {
      if (!state.profileContext || state.profile?.referralRewardsEnabled === false || !String(value || '').trim()) return;
      ensureReferralUi();
      window.MemberReferral.prefill(value);
      openLegacyReferral();
    },
    close: () => document.getElementById('closeMemberReferral')?.click(),
    isBusy: () => state.binding,
    prefill: (value) => {
      const input = document.getElementById('memberReferralInviteCode');
      if (!input) return;
      input.value = String(value || '').slice(0, 2048);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    shareUrl: referralShareUrl,
    copyLink: copyReferralLink,
  };})();
