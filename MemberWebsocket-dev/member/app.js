(() => {
  'use strict';

  const MEMBER_TIER_STYLE_KEYS = Object.freeze(['forest', 'midnight', 'ocean', 'sunset', 'lavender', 'rose', 'gold', 'platinum', 'mint', 'cherry']);
  const state = { config: null, idToken: '', profile: null, lineProfile: null, profileSaveLocked: false, phoneVerificationRequired: false, phoneOtpSentTo: '', phoneOtpSending: false, terms: null, termsCheckPromise: null, joinReturn: null, birthdayPicker: { opener: null } };
  const els = {};
  let nativeSignupPractice = null;
  let signupScopeExpired = false;
  let cardOpenRecorded = false;
  let avatarRenderVersion = 0;
  let joinFieldError = null;
  const LOGIN_PROGRESS_TICK_MS = 650;
  let loginProgressTimer = null;
  let loginProgressValue = 8;

  window.addEventListener('DOMContentLoaded', () => {
    window.MemberSystem.bindDialogKeyboard();
    ['app', 'loadingView', 'loadingProgress', 'loadingProgressBar', 'loadingProgressText', 'loadingStatus', 'errorView', 'errorTitle', 'errorMessage', 'retryButton', 'profileSetupView', 'profileForm', 'profileSurname', 'profileSalutation', 'profileBirthday', 'profileBirthdayDisplay', 'profileBirthdayPickerButton', 'profileBirthdayPickerModal', 'profileBirthdayPickerTitle', 'closeProfileBirthdayPicker', 'cancelProfileBirthdayPicker', 'confirmProfileBirthdayPicker', 'profileBirthdayPickerMessage', 'profileBirthdayMonth', 'profileBirthdayDay', 'profileCountryCode', 'profilePhone', 'profilePhoneVerification', 'profilePhoneSendCodeButton', 'profilePhoneCode', 'profilePhoneVerificationMessage', 'profileFormMessage', 'joinTermsSummary', 'joinTermsTitle', 'joinTermsBody', 'joinTermsAccepted', 'termsRenewView', 'renewTermsForm', 'renewTermsSummary', 'renewTermsTitle', 'renewTermsBody', 'renewTermsAccepted', 'renewTermsMessage', 'renewTermsButton', 'saveProfileButton', 'refreshProfileButton', 'memberView', 'memberPass', 'brandName', 'displayName', 'memberStatus', 'memberInitial', 'memberName', 'memberTier', 'joinedAt', 'memberBirthday', 'memberPhone', 'membershipProgress'].forEach((id) => { els[id] = document.getElementById(id); });
    els.retryButton.addEventListener('click', () => window.location.reload());
    els.refreshProfileButton.addEventListener('click', () => window.location.reload());
    els.profileForm.addEventListener('submit', saveProfile);
    els.profileForm.addEventListener('input', clearJoinErrorOnEdit);
    els.profileForm.addEventListener('change', clearJoinErrorOnEdit);
    els.profilePhoneSendCodeButton.addEventListener('click', sendPhoneVerificationCode);
    els.profilePhone.addEventListener('input', resetPhoneVerificationForChangedNumber);
    els.profileCountryCode.addEventListener('change', resetPhoneVerificationForChangedNumber);
    els.renewTermsForm.addEventListener('submit', acceptRenewedTerms);
    els.joinTermsAccepted.addEventListener('change', () => {
      if (nativeSignupPractice) { renderNativeSignupGuide(); return; }
      if (!signupScopeExpired && els.joinTermsAccepted.checked) void verifyTermsSelection('join');
    });
    els.renewTermsAccepted.addEventListener('change', () => {
      if (nativeSignupPractice) { renderNativeSignupGuide(); return; }
      if (!signupScopeExpired && els.renewTermsAccepted.checked) void verifyTermsSelection('renew');
    });
    state.birthdayPicker.fields = window.MemberBirthday.picker(
      els.profileBirthdayMonth, els.profileBirthdayDay, els.profileBirthdayPickerMessage,
      value => { els.confirmProfileBirthdayPicker.disabled = value === null; }
    );
    els.profileBirthdayPickerButton.addEventListener('click', openBirthdayPicker);
    els.closeProfileBirthdayPicker.addEventListener('click', closeBirthdayPicker);
    els.cancelProfileBirthdayPicker.addEventListener('click', closeBirthdayPicker);
    els.confirmProfileBirthdayPicker.addEventListener('click', confirmBirthdayPicker);
    els.profileBirthdayPickerModal.addEventListener('click', (event) => { if (event.target === els.profileBirthdayPickerModal) closeBirthdayPicker(); });
    els.profileBirthday.addEventListener('input', updateBirthdayInputDisplay);
    els.profileBirthday.addEventListener('change', updateBirthdayInputDisplay);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeBirthdayPicker(); });
    window.addEventListener('member-profile-updated', handleExternalProfileUpdate);
    updateBirthdayInputDisplay();
    window.MemberNativeSignupTutorial = Object.freeze({ open: openNativeSignupPractice, active: () => Boolean(nativeSignupPractice) });
    boot();
  });

  const startupMark = (stage) => window.performance?.mark?.('member-startup:' + stage);

  const joinDestinations = Object.freeze({booking:'booking',points:'points',event:'events',calendar:'calendar'});
  function captureJoinReturn() {
    try {
      const current = new URL(window.location.href);
      const top = current.searchParams;
      const raw = top.get('liff.state');
      const callback = raw ? new URL(raw, current.origin) : null;
      if (callback && callback.origin !== current.origin) return null;
      const nested = callback?.searchParams;
      // LINE keeps the configured endpoint query and may append the
      // same launch parameter. Equal values identify one destination;
      // conflicting values must never fall back to tab storage.
      const values = key => new Set([...top.getAll(key), ...(nested?.getAll(key) || [])]);
      const entries=values('joinFrom'), businesses=values('business');
      if (entries.size > 1 || businesses.size > 1) return null;
      const [entry]=entries;
      if (entry == null) return undefined; // No hint, distinct from an invalid hint.
      const [business='']=businesses;
      return Object.hasOwn(joinDestinations, entry) && (!business || /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business))
        ? {entry,business} : null;
    } catch { return null; }
  }
  function resolveJoinReturn(before, after) {
    // An invalid or conflicting explicit hint cannot fall back to tab storage.
    if (before === null || after === null || (before && after &&
      (before.entry !== after.entry || before.business !== after.business))) return null;
    return after || before;
  }
  function verifiedJoinReturn() {
    const saved=state.joinReturn;
    if (!saved || !state.config || saved.business !== String(state.config.business||'') ||
      state.config.grantedFeatures?.[joinDestinations[saved.entry]] === false) return null;
    return saved;
  }
  // Keep any original LIFF return pending until the member sees what was
  // saved. A successful enrollment must never require submitting it again.
  let joinNotice;
  async function acknowledgeJoinChange() {
    const dialog = document.getElementById('joinTechniciansAdjustedDialog');
    if (!dialog?.showModal || signupScopeExpired) return;
    const dismiss = () => dialog.close();
    joinNotice = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    window.addEventListener('member:access-ended', dismiss, { once: true });
    try {
      dialog.showModal();
      await joinNotice;
    } finally {
      window.removeEventListener('member:access-ended', dismiss);
      joinNotice = null;
    }
  }
  async function returnAfterJoin(profile) {
    if (joinNotice) await joinNotice;
    if (signupScopeExpired) return false;
    const isComplete = value => value?.profileComplete === true &&
      value.membershipRequired === false && value.status === 'active';
    if (!isComplete(profile)) return false;
    const saved=verifiedJoinReturn();
    if (!saved) return false;
    state.joinReturn=null;
    const config=state.config,idToken=state.idToken;
    const original = new URL('/'+saved.entry+'/', window.location.origin);
    if (saved.business) original.searchParams.set('business',saved.business);
    let target=original;
    if (saved.business && window.liff?.isInClient?.()) {
      const feature=joinDestinations[saved.entry];
      const context=window.BusinessContext,generation=context?.generation;
      let id=null;
      try { id=await context?.memberReturnLiff(config,feature); }
      catch (_) { /* Fall back to the original first-party page automatically. */ }
      if (state.config!==config||state.idToken!==idToken||
          context?.slug!==saved.business||context?.generation!==generation||
          !isComplete(state.profile)||config.grantedFeatures?.[feature]!==true) return false;
      if (id) {
        target = new URL('/'+encodeURIComponent(id)+'/', 'https://liff.line.me');
        target.searchParams.set('business',saved.business);
      }
    }
    window.BusinessContext?.clearMemberJoin?.(saved.business);
    // A same-window replacement doesn't rely on an SDK openWindow call
    // (which can be a silent no-op) or another click after saving.
    try { window.location.replace(target.href); }
    catch (_) {
      if (target===original) return false;
      try { window.location.replace(original.href); } catch (_) { return false; }
    }
    return true;
  }

  function persistJoinReturn() {
    const returning = verifiedJoinReturn();
    if (!returning) return;
    const current = new URL(window.location.href);
    if (current.searchParams.has('joinFrom')) return;
    current.searchParams.set('joinFrom',returning.entry);
    if (returning.business) current.searchParams.set('business',returning.business);
    try { window.history.replaceState(window.history.state,'',current.pathname+current.search+current.hash); } catch (_) {}
  }

  async function boot() {
    const beforeLine = captureJoinReturn();
    startupMark('start');
    setView('loading');
    try {
      startLoginProgress('正在取得開啟設定…', 18);
      state.config = await window.MemberSystem.loadConfig();
      startupMark('config-ready');
      startLoginProgress('正在驗證 LINE 身分…', 48);
      state.idToken = await window.MemberSystem.signIn(state.config, 'member', { deferPresence: true });
      // LINE may restore additional query parameters only after LIFF init.
      state.joinReturn = resolveJoinReturn(beforeLine, captureJoinReturn());
      persistJoinReturn();
      startLoginProgress('正在同步會員資料…', 92);
      startupMark('bootstrap-start');
      const membership = window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.bootstrap', { view: 'first-screen' });
      const lineFallback = decodedLineProfile();
      state.lineProfile = lineFallback;
      // The verified member response controls access. LINE presentation data
      // can arrive later without delaying the card, profile setup, or terms.
      void enrichLineProfile(lineFallback);
      const result = await membership;
      startupMark('bootstrap-ready');
      state.profile = result.profile || {};
      // No URL hint survived. Restore this tab's recent click only for an
      // authenticated applicant, not a normal visit by an existing member.
      // null means an explicit hint was invalid, so do not use the backup.
      if (state.joinReturn === undefined && state.profile.membershipRequired === true) {
        state.joinReturn = window.BusinessContext?.readMemberJoin?.(state.config);
        persistJoinReturn();
      }
      state.phoneVerificationRequired = result.phoneVerificationRequired === true;
      renderPhoneVerificationControls();
      updateTerms(result.terms);
      if (result.consentRequired && state.profile.profileComplete) {
        await completeLoginProgress('請確認更新後的條款');
        showStartupView('termsRenew');
        announceTourReady(state.profile);
        return;
      }
      if (!state.profile.profileComplete || state.profile.membershipRequired) {
        window.MemberTechnicianPreferences?.render('joinPreferredTechnicians', result.technicianChoices, state.profile);
        await completeLoginProgress('會員資料已準備完成');
        showStartupView('profileSetup');
        announceTourReady(state.profile);
        return;
      }
      if (await returnAfterJoin(state.profile)) return;
      renderProfile(state.profile);
      await completeLoginProgress('會員資料已準備完成');
      showStartupView('member');
      announceTourReady(state.profile);

    } catch (error) {
      stopLoginProgress();
      showError(error);
    } finally {
      stopLoginProgress();
      els.app.setAttribute('aria-busy', 'false');
    }
  }

  function smsPolicy() {
    const codes = state.profile?.phoneVerificationCountryCodes;
    return JSON.stringify([state.phoneVerificationRequired, Array.isArray(codes) ? [...new Set(codes)].sort() : null]);
  }

  function showStartupView(view) {
    setView(view);
    startupMark('view-' + view);
    showStartupDiagnostics();
    const config = state.config, idToken = state.idToken;
    // Public discovery can reopen this tab before the authorized profile arrives.
    // Keep the old card hidden and invalidate reads even across a same-user regrant.
    const business = config.business;
    const canRestore = () => {
      const session = window.MemberSystem.getSession?.('member');
      return Boolean(idToken) && session?.idToken === idToken && session.config?.business === business &&
        config.business === business && (window.BusinessContext?.slug || business) === business &&
        window.BusinessContext?.allows?.('membership') !== false;
    };
    let grant = { allowed: true, pending: false };
    window.addEventListener('business:features-changed', event => {
      const membership = event.detail?.features?.membership;
      if (membership === false) {
        grant = { allowed: false, pending: true };
        els.memberView.classList.add('hidden');
      } else if (membership === true) grant.allowed = true;
    });
    window.addEventListener('member:access-ended', () => { signupScopeExpired = true; }, { once: true });
    const update = async () => {
      if (signupScopeExpired) return;
      const current = grant;
      if (!current.allowed || (current.pending && !canRestore())) throw Error('會員功能尚未開放。');
      const setupNeeded = current.pending || !els.memberView.classList.contains('hidden');
      const latest = await window.MemberSystem.request(config, 'member', idToken, 'user.member.bootstrap',
        setupNeeded && !state.profile?.profileComplete ? { view: 'first-screen' } : {});
      if (current !== grant || signupScopeExpired) return;
      const profile = latest && latest.profile && typeof latest.profile === 'object' ? latest.profile : null;
      if (current.pending && (!canRestore() || profile?.status !== 'active' ||
          typeof profile.lineUserId !== 'string' || !profile.lineUserId.trim() ||
          typeof profile.profileComplete !== 'boolean' || typeof profile.membershipRequired !== 'boolean')) {
        throw Error('無法確認目前的會員資料。');
      }
      if (!profile) return;
      const previousPolicy = smsPolicy();
      const contactChanged = state.profile?.lineUserId !== profile.lineUserId || state.profile?.phone !== profile.phone;
      state.profile = profile;
      state.phoneVerificationRequired = latest.phoneVerificationRequired === true;
      nativeSignupPractice?.checkScope();
      if (signupScopeExpired) return;
      renderPhoneVerificationControls();
      updateTerms(latest.terms);
      if (latest.consentRequired && profile.profileComplete) {
        const changed = els.termsRenewView.classList.contains('hidden');
        setView('termsRenew');
        if (changed || current.pending) announceTourReady(profile);
        current.pending = false;
        return;
      }
      if (!profile.profileComplete || profile.membershipRequired) {
        if (current.pending || !els.memberView.classList.contains('hidden')) {
          window.MemberTechnicianPreferences?.render('joinPreferredTechnicians', latest.technicianChoices, profile);
          setView('profileSetup');
          announceTourReady(profile);
        }
        current.pending = false;
        return;
      }
      if (await returnAfterJoin(profile) || current !== grant || signupScopeExpired) return;
      const changed = els.memberView.classList.contains('hidden');
      renderProfile(profile);
      setView('member');
      if (changed || current.pending || contactChanged || previousPolicy !== smsPolicy()) announceTourReady(profile);
      current.pending = false;
    };
    // Subscribe regardless of the initial view so later authorization and
    // membership changes render even while setup or new terms are open.
    const stopSync = window.MemberSystem.subscribeRealtime(config, 'member', update);
    // An isolated shop uses authenticated revision checks, not the shared
    // anonymous Realtime client. Load the pinned SDK only for the legacy site.
    const source = document.getElementById('member-realtime-sdk');
    if (!config.business && config.realtimeEnabled !== false && !window.supabase?.createClient && source?.dataset.src && source.dataset.integrity) {
      const script = document.createElement('script');
      script.src = source.dataset.src;
      script.integrity = source.dataset.integrity;
      script.crossOrigin = 'anonymous';
      script.addEventListener('load', () => {
        if (!window.supabase?.createClient || window.MemberSystem.getSession?.('member')?.idToken !== idToken) return;
        stopSync?.();
        window.MemberSystem.subscribeRealtime(config, 'member', update);
      }, { once: true });
      document.head.append(script);
    }
    window.MemberSystem.startMemberPresence?.(config, idToken);
  }

  // Opt-in device measurements are shown only on the testing branch. No
  // tokens, account fields, URL details, telemetry destination, or uploads.
  function showStartupDiagnostics() {
    if (window.location?.hostname !== 'integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app') return;
    const query = new URLSearchParams(window.location.search);
    let enabled = query.get('startupDiagnostics') === '1';
    try {
      const lineState = query.get('liff.state');
      if (lineState) enabled ||= new URL(lineState, window.location.origin).searchParams.get('startupDiagnostics') === '1';
    } catch (_) {}
    if (!enabled) return;
    const items = window.performance?.getEntriesByType?.('mark') || [];
    const details = document.createElement('details');
    details.id = 'member-startup-diagnostics';
    details.open = true;
    const title = document.createElement('summary');
    title.textContent = '首屏量測（從開頁起算）';
    const output = document.createElement('pre');
    output.textContent = items.filter((item) => item.name.startsWith('member-startup:'))
      .map((item) => item.name.slice('member-startup:'.length) + ' ' + Math.round(item.startTime) + ' ms').join('\n');
    details.append(title, output);
    document.body.append(details);
  }

  function handleExternalProfileUpdate(event) {
    const profile = event?.detail?.profile;
    if (signupScopeExpired || !profile || typeof profile !== 'object') return;
    state.profile = profile;
    nativeSignupPractice?.checkScope();
    if (signupScopeExpired) return;
    if (profile.profileComplete && !profile.membershipRequired) {
      renderProfile(profile);
      setView('member');
      announceTourReady(profile);
    }
  }

  function decodedLineProfile() {
    try {
      const decoded = window.TestModeClient?.getSessionToken?.() ? null : window.liff?.getDecodedIDToken?.();
      return {
        displayName: String(decoded?.name || ''),
        pictureUrl: normalizeLinePictureUrl(decoded?.picture),
      };
    } catch (_) {
      return { displayName: '', pictureUrl: '' };
    }
  }

  async function enrichLineProfile(fallback) {
    try {
      if (window.TestModeClient?.getSessionToken?.() || typeof window.liff?.getProfile !== 'function') return;
      const profile = await window.liff.getProfile();
      const displayName = String(profile?.displayName || fallback.displayName);
      const pictureUrl = normalizeLinePictureUrl(profile?.pictureUrl) || fallback.pictureUrl;
      if (displayName === fallback.displayName && pictureUrl === fallback.pictureUrl) return;
      state.lineProfile = { displayName, pictureUrl };
      if (state.profile && !els.memberView.classList.contains('hidden')) renderMemberIdentity(state.profile);
    } catch (_) {
      // Optional enrichment must never replace an authorized view with an error.
    }
  }

  function normalizeLinePictureUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:') return '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function renderProfile(profile) {
    const brandName = String(state.config.business ? state.config.brandName || '會員系統' : '會員系統');
    const status = String(profile.status || 'active').toLowerCase();
    const isActive = status === 'active';
    els.brandName.textContent = brandName;
    renderMemberIdentity(profile);
    const tierEnabled=state.config?.membershipTierEnabled!==false && profile.membershipTierEnabled!==false;
    els.memberTier.hidden=!tierEnabled;
    els.memberTier.textContent=tierEnabled?String(profile.tier || '銅級會員'):'';
    const tierStyleKey=tierEnabled?safeTierStyle(profile.tierStyleKey):'platinum';
    MEMBER_TIER_STYLE_KEYS.forEach((styleKey) => els.memberPass.classList.remove(`tier-style-${styleKey}`));
    els.memberPass.classList.add(`tier-style-${tierStyleKey}`);
    els.memberPass.dataset.tierStyle = tierStyleKey;
    els.joinedAt.textContent = window.MemberSystem.formatDate(profile.joinedAt);
    const surname = String(profile.surname || '').trim();
    const salutation = String(profile.salutation || '').trim().toLowerCase();
    const salutationLabel = salutation === 'mr' ? '先生' : salutation === 'ms' ? '小姐' : '';
    const honorificName = surname && salutationLabel ? `${surname}${salutationLabel}` : surname || salutationLabel;
    const honorificDisplay = document.getElementById('memberHonorificName');
    if (honorificDisplay) honorificDisplay.textContent = honorificName || '未填寫';
    els.memberBirthday.textContent = window.MemberBirthday.format(profile.birthday) || '未填寫';
    els.memberPhone.textContent = (window.BookingContactPhone?.format(profile.phone) ?? String(profile.phone || '').trim()) || '未填寫';
    window.MembershipProgress.render(els.membershipProgress, profile);
    els.membershipProgress.hidden=!tierEnabled;
    window.MemberMonthlyTierBenefits?.bind(document.querySelector('[data-member-monthly-tier-widget]'), state.config, state.idToken, profile, 'member');
    els.memberStatus.textContent = isActive ? '使用中' : '暫停';
    els.memberStatus.parentElement.classList.toggle('inactive', !isActive);
  }

  function announceTourReady(profile) {
    try { window.dispatchEvent(new CustomEvent('member-profile-ready', { detail: { profile } })); } catch (_) {}
  }

  function renderMemberIdentity(profile) {
    const displayName = String(profile.displayName || state.lineProfile?.displayName || 'LINE 使用者');
    els.displayName.textContent = displayName;
    els.memberName.textContent = displayName;
    renderMemberAvatar(state.lineProfile?.pictureUrl, displayName);
  }

  function renderMemberAvatar(pictureUrl, displayName) {
    const version = ++avatarRenderVersion;
    const initials = window.MemberSystem.initials(displayName);
    els.memberInitial.textContent = initials;
    els.memberInitial.style.backgroundImage = '';
    els.memberInitial.style.backgroundSize = '';
    els.memberInitial.style.backgroundPosition = '';
    els.memberInitial.style.backgroundRepeat = '';
    els.memberInitial.style.color = '';

    const url = normalizeLinePictureUrl(pictureUrl);
    if (!url) return;

    const image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      if (version !== avatarRenderVersion) return;
      els.memberInitial.style.backgroundImage = `url("${url.replaceAll('"', '%22')}")`;
      els.memberInitial.style.backgroundSize = 'cover';
      els.memberInitial.style.backgroundPosition = 'center';
      els.memberInitial.style.backgroundRepeat = 'no-repeat';
      els.memberInitial.style.color = 'transparent';
    };
    image.onerror = () => {
      if (version !== avatarRenderVersion) return;
      els.memberInitial.textContent = initials;
      els.memberInitial.style.backgroundImage = '';
      els.memberInitial.style.color = '';
    };
    image.src = url;
  }



  // Explicit, controller-owned mock boundary: the original form and birthday
  // picker remain real DOM; only practice-local OTP and completion are changed.
  // This staged adapter is enabled only in isolated tests until the full card
  // is ready. Never return mock profile data into normal success handlers.
  function openNativeSignupPractice(trigger,kind,scopeValid) {
    if (signupScopeExpired) return false;
    if(nativeSignupPractice)return true;
    const signup=kind==='memberSetup',view=signup?els.profileSetupView:els.termsRenewView,form=signup?els.profileForm:els.renewTermsForm;
    if(typeof scopeValid!=='function'||!scopeValid()||!state.idToken||!state.terms||state.phoneOtpSending||state.profileSaveLocked||state.termsCheckPromise||view.classList.contains('hidden')||(signup?els.saveProfileButton.disabled:els.renewTermsButton.disabled))return false;
    const get=id=>document.getElementById(id),hint=get('memberTourDialog'),next=get('memberTourNext'),back=get('memberTourBack'),skip=get('memberTourSkip'),dismiss=get('memberTourDismiss');
    if(![hint,next,back,skip,dismiss].every(Boolean)||!hint.classList.contains('hidden'))return false;
    const originalParent=hint.parentNode,originalNext=hint.nextSibling;
    const originalJoinError=joinFieldError?{control:joinFieldError.control,message:joinFieldError.message}:null;
    const draftIdentity=state.profile?.lineUserId,draftBusiness=window.BusinessContext?.slug,draftGeneration=window.BusinessContext?.generation;
    const sameDraftScope=()=>state.profile?.lineUserId===draftIdentity&&window.BusinessContext?.slug===draftBusiness&&window.BusinessContext?.generation===draftGeneration;
    const fields=[...form.querySelectorAll('input,select,textarea')].map(el=>({el,value:el.value,checked:el.checked}));
    const messages=[els.profileFormMessage,els.profilePhoneVerificationMessage,els.renewTermsMessage].map(el=>({el,text:el.textContent,className:el.className}));
    const details=[...form.querySelectorAll('details')].map(el=>({el,open:el.open}));
    const initialTerms = state.terms;
    const initialPolicy = smsPolicy();
    const practice = {
      kind, completed:false, otpSentTo:'', cleanup:[],
      valid: () => nativeSignupPractice === practice && scopeValid() && sameDraftScope()
        && !view.classList.contains('hidden') && !document.body.hasAttribute('data-member-idle-locked')
        && sameTermsVersion(initialTerms, state.terms),
    };
    nativeSignupPractice=practice;
    clearJoinFieldError();
    const listen=(el,type,fn,options)=>{el.addEventListener(type,fn,options);practice.cleanup.push(()=>el.removeEventListener(type,fn,options));};
    const stop=(restore, accessEnded=false)=>{
      if(nativeSignupPractice!==practice)return;
      window.NativePagePractice?.markPracticeTarget?.(practice,null);
      nativeSignupPractice=null;practice.cleanup.forEach(fn=>fn());
      clearJoinFieldError();
      if(hint.parentNode!==originalParent)originalParent.insertBefore(hint,originalNext?.parentNode===originalParent?originalNext:null);
      hint.classList.add('hidden');hint.classList.remove('member-native-inline');hint.setAttribute('role','dialog');hint.setAttribute('aria-modal','true');next.hidden=false;back.hidden=false;skip.hidden=false;
      closeBirthdayPicker();
      // Never turn a simulated draft into a live form for a different member or business.
      if (accessEnded || !sameDraftScope() || window.BusinessContext?.allows?.('membership') === false) {
        signupScopeExpired = true;
        els.profileForm.reset();
        els.renewTermsForm.reset();
        els.profileBirthday.value = '';
        updateBirthdayInputDisplay();
        state.phoneOtpSentTo = '';
        window.MemberPhone?.pauseSmsCountdown?.(els.profilePhoneSendCodeButton);
        els.profilePhoneSendCodeButton.textContent = '發送簡訊驗證碼';
        els.profilePhoneSendCodeButton.disabled = els.saveProfileButton.disabled = els.renewTermsButton.disabled = true;
        for (const {el} of messages) el.textContent = '';
        showError({message:'會員或商家狀態已變更，請重新整理後再操作。'});
        return;
      }
      if (!view.classList.contains('hidden')) {
        for(const item of fields){item.el.value=item.value;if(item.el.type==='checkbox'||item.el.type==='radio')item.el.checked=item.checked;}
        for(const item of messages){item.el.textContent=item.text;item.el.className=item.className;}
        for(const item of details)item.el.open=item.open;
        updateBirthdayInputDisplay();
        if (signup) {
          if (initialPolicy !== smsPolicy()) {
            state.phoneOtpSentTo = '';
            els.profilePhoneCode.value = '';
            showPhoneVerificationMessage('簡訊驗證設定已更新，請重新確認手機號碼。');
          }
          renderPhoneVerificationControls();
        }
        if(originalJoinError&&restore&&scopeValid())showJoinFieldError(originalJoinError.control,originalJoinError.message);
        if(restore&&scopeValid())trigger?.focus({preventScroll:true});
      } else {
        form.reset();
        if (signup) {
          els.profileBirthday.value = '';
          updateBirthdayInputDisplay();
          state.phoneOtpSentTo = '';
          showPhoneVerificationMessage('');
          renderPhoneVerificationControls();
        }
      }
    };
    practice.checkScope = () => {
      if (!sameDraftScope() || (signup && initialPolicy !== smsPolicy())) stop(false);
    };
    practice.stop = stop;
    const block=e=>{if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();};
    const guard=e=>{
      if(!practice.valid()){block(e);stop(false);return;}
      const target=e.target instanceof Element?e.target:null;if(!target||e.type==='auxclick'||e.type==='drop'){block(e);return;}
      if(e.type==='submit'){if(target!==form)block(e);return;}
      if(hint.contains(target))return;
      if((form.contains(target)||signup&&els.profileBirthdayPickerModal.contains(target))&&!target.closest('a[href],#refreshProfileButton'))return;
      block(e);
    };
    for(const type of ['click','submit','auxclick','drop'])listen(window,type,guard,true);
    listen(window,'keydown',e=>{if(e.key==='Escape'&&(!signup||els.profileBirthdayPickerModal.classList.contains('hidden'))){e.preventDefault();e.stopImmediatePropagation();stop(true);}},true);
    listen(dismiss,'click',()=>stop(true));
    if(signup)listen(els.profileSurname,'keydown',event=>{
      if(event.key==='Enter'&&!event.isComposing&&!els.profileSurname.value.trim()){
        event.preventDefault();
        showJoinFieldError(els.profileSurname,'請填寫姓氏。');
      }
    });
    listen(view,'input',renderNativeSignupGuide);listen(view,'change',renderNativeSignupGuide);
    for(const type of ['business:features-changed','pagehide'])listen(window,type,()=>stop(false));
    listen(window,'member:access-ended',()=>stop(false,true));
    listen(window,'member-profile-ready',()=>{if(!practice.valid())stop(false);});
    const observer=new MutationObserver(()=>{if(!practice.valid())stop(false);});observer.observe(view,{attributes:true,attributeFilter:['class','hidden','data-member-allowed']});practice.cleanup.push(()=>observer.disconnect());
    if (signup) {
      for (const {el} of fields) {
        if (el.id === 'profileCountryCode') continue;
        if (el.type === 'checkbox') el.checked = false;
        else el.value = '';
      }
      updateBirthdayInputDisplay();
      renderPhoneVerificationControls();
      showPhoneVerificationMessage('教學只需練習範例手機，不會發送真簡訊。');
    } else els.renewTermsAccepted.checked=false;
    form.before(hint);hint.classList.add('member-native-inline');hint.classList.remove('hidden');hint.setAttribute('role','region');hint.removeAttribute('aria-modal');next.hidden=true;back.hidden=true;skip.hidden=true;
    renderNativeSignupGuide();return true;
  }

  const practiceNumbers = {
    '+886': '0912000000', '+86': '13812345678', '+852': '61234567',
    '+853': '61234567', '+65': '81234567', '+60': '01112345678',
  };
  function signupPracticePhoneHint() {
    const country = els.profileCountryCode.value;
    const phone = window.MemberPhone?.compose(country, els.profilePhone.value);
    const allowed = state.profile?.phoneVerificationCountryCodes;
    if (phone) return state.phoneVerificationRequired
      ? window.MemberPhone?.smsValidationMessage?.(phone, allowed) : '';
    if (state.phoneVerificationRequired && Array.isArray(allowed) && !allowed.includes(country)) {
      return allowed.length ? '請先選擇已開放簡訊的地區。' : '目前沒有開放簡訊的地區，暫時無法練習驗證。';
    }
    const example = practiceNumbers[country];
    return example ? '請輸入練習號碼 ' + example + '，不需真個資。' : '請依所選地區輸入練習號碼，不需真個資。';
  }

  function renderNativeSignupGuide() {
    const practice=nativeSignupPractice;if(!practice)return;
    const get=id=>document.getElementById(id);
    const phoneHint = practice.kind === 'memberSetup' && signupPracticePhoneHint();
    let target,title,description;
    if (practice.completed) {
      target=get('memberTourDismiss');
      title=practice.kind==='memberSetup'?'模擬加入完成':'模擬同意完成';
      description='沒有建立會員、發送簡訊、記錄同意或跳轉頁面。關閉後恢復原資料。';
    } else if (practice.kind==='memberTerms') {
      target=els.renewTermsAccepted.checked?els.renewTermsButton:els.renewTermsAccepted;
      title='閱讀並同意新版條款';
      description=els.renewTermsAccepted.checked?'按「同意並繼續」模擬完成。':'讀完條款後，勾選同意。';
    } else if (!els.profileBirthdayPickerModal.classList.contains('hidden')) {
      target=!els.profileBirthdayMonth.value ? els.profileBirthdayMonth
        : els.confirmProfileBirthdayPicker.disabled ? els.profileBirthdayDay : els.confirmProfileBirthdayPicker;
      title='生日（選填）';
      description=els.profileBirthdayPickerMessage.textContent || (els.profileBirthdayMonth.value
        ? '按「完成」套用練習月日。' : '可選擇月份和日期，或保留「不填寫」並按「完成」。');
    } else if (!els.profileSurname.value.trim() || !els.profileSalutation.value) {
      target=els.profileSurname.value.trim()?els.profileSalutation:els.profileSurname;
      title='填寫姓氏及稱謂';
      description=target===els.profileSurname?'輸入練習姓氏，例如「林」。':'選擇練習用的稱謂。';
    } else if (phoneHint) {
      const allowed=state.profile?.phoneVerificationCountryCodes;
      target=state.phoneVerificationRequired && Array.isArray(allowed) && !allowed.includes(els.profileCountryCode.value)
        ? els.profileCountryCode : els.profilePhone;
      title='輸入練習手機';description=(els.profileBirthday.value ? '' : '生日可留白或選擇月日。')+phoneHint;
    } else if (state.phoneVerificationRequired && !practice.otpSentTo) {
      target=els.profilePhoneSendCodeButton;
      title='模擬發送驗證碼';description='按「模擬發送驗證碼」練習，不會發真簡訊。';
    } else if (state.phoneVerificationRequired && els.profilePhoneCode.value.trim()!=='123456') {
      target=els.profilePhoneCode;
      title='輸入練習驗證碼';description='請在原驗證碼欄輸入 123456。';
    } else if (!els.joinTermsAccepted.checked) {
      target=els.joinTermsAccepted;
      title='閱讀會員條款';description='核對聯絡電話，閱讀原條款並勾選同意。';
    } else {
      target=els.saveProfileButton;
      title='核對並送出';description='核對資料後按原加入會員按鈕，將顯示模擬結果。';
    }
    if(practice.kind==='memberSetup'){
      const dialog=get('memberTourDialog');
      if(!els.profileBirthdayPickerModal.classList.contains('hidden')){
        if(!els.profileBirthdayPickerModal.contains(dialog))els.profileBirthdayPickerTitle.after(dialog);
      }else if(dialog.nextElementSibling!==els.profileForm)els.profileForm.before(dialog);
      if(phoneHint&&els.profilePhone.value.trim()){
        const phone=window.MemberPhone?.compose(els.profileCountryCode.value,els.profilePhone.value);
        const warning=state.phoneVerificationRequired && phone && window.MemberPhone?.smsValidationMessage?.(phone,state.profile?.phoneVerificationCountryCodes);
        if(warning)showPhoneVerificationMessage(warning);
      }
    }
    window.NativePagePractice?.markPracticeTarget?.(practice,target);
    get('memberTourTitle').textContent=title;get('memberTourDescription').textContent='教學模式・'+description;get('memberTourProgress').textContent='使用教學';
  }

  function showPhoneVerificationMessage(message) {
    els.profilePhoneVerificationMessage.textContent = message;
  }

  function renderPhoneVerificationControls() {
    if (!nativeSignupPractice && state.phoneOtpSentTo && (!state.phoneVerificationRequired ||
        window.MemberPhone?.smsValidationMessage?.(state.phoneOtpSentTo, state.profile?.phoneVerificationCountryCodes))) {
      state.phoneOtpSentTo = '';
      els.profilePhoneCode.value = '';
      showPhoneVerificationMessage('簡訊驗證設定已更新，請重新確認手機號碼。');
    }
    window.MemberPhone?.markSmsRegions?.(els.profileCountryCode, state.phoneVerificationRequired, state.profile?.phoneVerificationCountryCodes);
    els.profilePhoneVerification.classList.toggle('hidden', !state.phoneVerificationRequired);
    if (nativeSignupPractice?.kind === 'memberSetup') {
      window.MemberPhone?.pauseSmsCountdown?.(els.profilePhoneSendCodeButton);
      els.profilePhoneSendCodeButton.disabled = false;
      els.profilePhoneSendCodeButton.textContent = '模擬發送驗證碼';
    } else if (!state.phoneOtpSending) {
      window.MemberPhone?.renderSmsCooldownButton?.(els.profilePhoneSendCodeButton,
        state.phoneOtpSentTo ? '重新發送驗證碼' : '發送簡訊驗證碼');
    }
    if (!state.profileSaveLocked) {
      els.saveProfileButton.textContent = state.phoneVerificationRequired ? '驗證手機並加入會員' : verifiedJoinReturn() ? '加入會員並返回原入口' : '加入會員並開啟會員卡';
    }
  }

  function resetPhoneVerificationForChangedNumber() {
    if (signupScopeExpired) return;
    if (nativeSignupPractice) {
      const phone=window.MemberPhone?.compose(els.profileCountryCode.value,els.profilePhone.value)||'';
      if(nativeSignupPractice.otpSentTo&&nativeSignupPractice.otpSentTo!==phone){nativeSignupPractice.otpSentTo='';els.profilePhoneCode.value='';showPhoneVerificationMessage('教學：手機號碼變更，請重新模擬發送。');}
      renderNativeSignupGuide();return;
    }
    const current = window.MemberPhone?.compose(els.profileCountryCode.value, els.profilePhone.value) || '';
    if (state.phoneOtpSentTo && current !== state.phoneOtpSentTo) {
      state.phoneOtpSentTo = '';
      els.profilePhoneCode.value = '';
      showPhoneVerificationMessage('手機號碼已變更，請重新發送驗證碼。');
    }
    window.MemberPhone?.renderSmsCooldownButton?.(els.profilePhoneSendCodeButton,
      state.phoneOtpSentTo ? '重新發送驗證碼' : '發送簡訊驗證碼');
  }

  async function sendPhoneVerificationCode() {
    const practice=nativeSignupPractice;
    if (signupScopeExpired || !state.phoneVerificationRequired || state.phoneOtpSending) return;
    if (practice && (!practice.valid() || practice.completed || practice.kind !== 'memberSetup')) return;
    if (!practice && window.MemberPhone?.smsCooldownRemaining?.() > 0) return;
    const phone = window.MemberPhone?.compose(els.profileCountryCode.value, els.profilePhone.value) || '';
    if (!phone) return showPhoneVerificationMessage('請先輸入正確且可接收簡訊的手機號碼。');
    const smsError = window.MemberPhone?.smsValidationMessage?.(phone, state.profile?.phoneVerificationCountryCodes);
    if (smsError) return showPhoneVerificationMessage(smsError);
    if (practice) {
      practice.otpSentTo = phone;
      els.profilePhoneCode.value = '';
      showPhoneVerificationMessage('模擬簡訊已發送：請輸入練習驗證碼 123456，不會發送真簡訊。');
      els.profilePhoneCode.focus();
      renderNativeSignupGuide();
      return;
    }
    state.phoneOtpSending = true;
    const finishFeedback = window.AsyncActionFeedback?.begin('正在發送手機驗證碼…');
    els.profilePhoneSendCodeButton.disabled = true;
    els.profilePhoneSendCodeButton.textContent = '正在發送…';
    try {
      const result = await window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.phone.send', { phone });
      if (result?.sent === true) window.MemberPhone?.rememberSmsCooldown?.(result.retryAfterSeconds);
      const stillCurrent = window.MemberPhone?.compose(els.profileCountryCode.value, els.profilePhone.value) === phone;
      if (stillCurrent) {
        state.phoneOtpSentTo = phone;
        els.profilePhoneCode.value = '';
        showPhoneVerificationMessage('驗證碼已發送。請輸入收到的驗證碼，按「驗證手機並加入會員」。');
        els.profilePhoneCode.focus();
      } else {
        state.phoneOtpSentTo = '';
        showPhoneVerificationMessage('手機號碼已變更，請重新發送驗證碼。');
      }
    } catch (error) {
      if (error?.code === 'PHONE_VERIFY_COOLDOWN') {
        window.MemberPhone?.rememberSmsCooldown?.(error?.details?.retryAfterSeconds);
      }
      showPhoneVerificationMessage(error?.message || '驗證碼暫時無法發送，請稍後再試。');
    } finally {
      finishFeedback?.();
      state.phoneOtpSending = false;
      renderPhoneVerificationControls();
    }
  }

  function validJoinVerification(phone, practice) {
    if (!state.phoneVerificationRequired) return true;
    const smsError = window.MemberPhone?.smsValidationMessage?.(phone, state.profile?.phoneVerificationCountryCodes);
    if (smsError) showJoinFieldError(smsError.includes('尚未開放') ? els.profileCountryCode : els.profilePhone, smsError);
    else if ((practice ? practice.otpSentTo : state.phoneOtpSentTo) !== phone) showJoinFieldError(els.profilePhoneSendCodeButton,'請先發送此手機號碼的簡訊驗證碼。');
    else if (!/^[0-9]{6}$/.test(String(els.profilePhoneCode.value || '').trim())) showJoinFieldError(els.profilePhoneCode,'請輸入收到的簡訊驗證碼。');
    else return true;
    return false;
  }

  async function saveProfile(event) {
    event.preventDefault();
    if (signupScopeExpired) return;
    const practice=nativeSignupPractice;
    if(practice&&(!practice.valid()||practice.completed||practice.kind!=='memberSetup'))return;
    if (state.profileSaveLocked) return showUncertainSaveMessage();
    clearJoinFieldError();
    hideMessage();
    const surname=String(els.profileSurname.value || '').trim();
    const salutation=String(els.profileSalutation.value || '');
    if (!surname || surname.length>40) return showJoinFieldError(els.profileSurname,'請填寫姓氏。');
    if (!['mr','ms'].includes(salutation)) return showJoinFieldError(els.profileSalutation,'請選擇稱謂。');
    if (!els.profileBirthdayPickerModal.classList.contains('hidden')) {
      els.profileBirthdayMonth.focus();
      return;
    }
    const birthday = window.MemberBirthday.normalize(els.profileBirthday.value);
    const phone = window.MemberPhone?.compose(els.profileCountryCode.value, els.profilePhone.value) || '';
    if (birthday === null) return showJoinFieldError(els.profileBirthdayPickerButton,'請選擇正確的生日月日，或清空月份。');
    if (!phone) return showJoinFieldError(els.profileCountryCode.value ? els.profilePhone : els.profileCountryCode,'請選擇國碼並填寫正確的電話號碼。');
    if (!validJoinVerification(phone, practice)) return;
    if (!state.terms) return showMessage('目前尚無有效會員條款，請稍後再試或聯繫管理員。');
    if (!els.joinTermsAccepted.checked) return showJoinFieldError(els.joinTermsAccepted,'請閱讀並勾選同意會員條款。');
    if(practice){
      if(state.phoneVerificationRequired&&els.profilePhoneCode.value.trim()!=='123456')return showJoinFieldError(els.profilePhoneCode,'練習驗證碼不正確，請輸入 123456。');
      practice.completed=true;renderNativeSignupGuide();return;
    }
    if (state.termsCheckPromise) {
      const stillCurrent = await state.termsCheckPromise;
      if (!stillCurrent || !els.joinTermsAccepted.checked) return;
    }
    setSaving(true);
    const finishFeedback = window.AsyncActionFeedback?.begin('正在儲存會員資料…');
    try {
      const preflight = await preflightTermsForWrite();
      if (preflight.changed) {
        showMessage(preflight.terms
          ? '會員條款已更新，已載入最新版本。請重新閱讀並勾選同意後再送出。'
          : '目前尚無有效會員條款，請稍後再試或聯繫管理員。');
        return;
      }
      // The terms preflight can also change the SMS requirements for this number.
      if (signupScopeExpired || !validJoinVerification(phone)) return;
      const result = await window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.profile.save', { birthday, phone, surname, salutation, termsId: state.terms.id, termsVersion: state.terms.version, accepted: true,
        ...window.MemberTechnicianPreferences?.changes('joinPreferredTechnicians', state.profile),
        ...(state.phoneVerificationRequired ? { otpCode: String(els.profilePhoneCode.value || '').trim() } : {}) });
      state.profile = result.profile || {};
      if (result.joinTechniciansAdjusted === true) {
        // Feedback captures clicks and makes every other control inert. The
        // write has completed, so release it before waiting for an answer.
        finishFeedback?.();
        await acknowledgeJoinChange();
      }
      if (signupScopeExpired || await returnAfterJoin(state.profile)) return;
      renderProfile(state.profile);
      setView('member');
      announceTourReady(state.profile);
      window.MemberSystem.subscribeRealtime(state.config, 'member', async () => {
        const fresh = await window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.bootstrap');
        if (fresh && fresh.profile && fresh.profile.profileComplete) { state.profile = fresh.profile; renderProfile(state.profile); }
      });
    } catch (error) {
      if (error && error.code === 'API_RESPONSE_UNCERTAIN') {
        state.profileSaveLocked = true;
        showUncertainSaveMessage();
      } else if (error?.code === 'TERMS_VERSION_STALE') {
        try {
          const fresh = await recoverLatestTerms(error);
          showMessage(fresh?.terms
            ? '會員條款已更新，已載入最新版本。請重新閱讀並勾選同意後再送出。'
            : '目前尚無有效會員條款，請稍後再試或聯繫管理員。');
        } catch (_) {
          showMessage('會員條款已更新，但最新內容載入失敗，請重新整理後再試。');
        }
      } else {
        const field=({INVALID_SURNAME:els.profileSurname,INVALID_SALUTATION:els.profileSalutation,
          INVALID_BIRTHDAY:els.profileBirthdayPickerButton,INVALID_PHONE:els.profilePhone,
          PHONE_COUNTRY_UNAVAILABLE:els.profileCountryCode,PHONE_MOBILE_REQUIRED:els.profilePhone,
          TERMS_CONSENT_REQUIRED:els.joinTermsAccepted,PHONE_OTP_INVALID:els.profilePhoneCode,
          PHONE_OTP_EXPIRED:els.profilePhoneSendCodeButton})[error?.code];
        const message=error?.message || '資料暫時無法儲存，請稍後再試。';
        if (field && !field.closest('.hidden')) showJoinFieldError(field,message);
        else showMessage(message);
      }
    } finally {
      finishFeedback?.();
      setSaving(false);
    }
  }

  function updateTerms(terms) {
    // Restore any non-practice draft first, then reset consent for the new version.
    if (nativeSignupPractice && !sameTermsVersion(state.terms, terms)) nativeSignupPractice.stop(false);
    if (signupScopeExpired) return;
    state.terms = terms || null;
    for (const prefix of ['join', 'renew']) {
      els[prefix + 'TermsSummary'].textContent = terms ? `${terms.summary || terms.title}（版本 ${terms.version}）` : '目前尚無有效會員條款，請聯繫管理員。';
      els[prefix + 'TermsTitle'].textContent = terms ? `${terms.title} · v${terms.version}（完整內容）` : '條款尚未發佈';
      els[prefix + 'TermsBody'].textContent = terms?.body || '';
      els[prefix + 'TermsAccepted'].checked = false;
    }
    els.saveProfileButton.disabled = !terms;
    els.renewTermsButton.disabled = !terms;
  }

  function sameTermsVersion(left, right) {
    return Boolean(
      left
      && right
      && String(left.id || '') === String(right.id || '')
      && String(left.version || '') === String(right.version || '')
    );
  }

  async function fetchLatestTermsSnapshot() {
    const fresh = await window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.bootstrap');
    if (!els.profileSetupView.classList.contains('hidden') && Array.isArray(state.profile?.phoneVerificationCountryCodes)
        && !Array.isArray(fresh?.profile?.phoneVerificationCountryCodes)) {
      throw new Error('目前無法確認簡訊驗證設定，請稍後再試。');
    }
    if (fresh?.profile && typeof fresh.profile === 'object' && !signupScopeExpired) {
      const previous = smsPolicy();
      state.profile = fresh.profile;
      if (typeof fresh.phoneVerificationRequired === 'boolean') state.phoneVerificationRequired = fresh.phoneVerificationRequired;
      // Redraw just the policy. Reapplying the full profile overwrites the applicant's draft.
      if (previous !== smsPolicy()) {
        nativeSignupPractice?.checkScope();
        if (!signupScopeExpired) renderPhoneVerificationControls();
      }
    }
    return fresh || {};
  }

  async function preflightTermsForWrite() {
    const previous = state.terms;
    const fresh = await fetchLatestTermsSnapshot();
    const latest = fresh.terms || null;
    const changed = !sameTermsVersion(previous, latest);
    if (changed) updateTerms(latest);
    return { changed, terms: latest, consentRequired: Boolean(fresh.consentRequired) };
  }

  function termsMessageElement(kind) {
    return kind === 'renew' ? els.renewTermsMessage : els.profileFormMessage;
  }

  function showTermsSyncMessage(kind, message) {
    const target = termsMessageElement(kind);
    target.textContent = message;
    target.classList.remove('hidden');
  }

  async function verifyTermsSelection(kind) {
    const checkbox = kind === 'renew' ? els.renewTermsAccepted : els.joinTermsAccepted;
    if (!checkbox.checked || !state.terms) return false;
    const selectedTerms = state.terms;
    const pending = (async () => {
      try {
        const fresh = await fetchLatestTermsSnapshot();
        const latest = fresh.terms || null;
        if (!sameTermsVersion(selectedTerms, latest)) {
          updateTerms(latest);
          showTermsSyncMessage(kind, latest
            ? '會員條款剛剛更新，已切換到最新版本。請重新閱讀後再次勾選同意。'
            : '目前尚無有效會員條款，請稍後再試或聯繫管理員。');
          return false;
        }
        return true;
      } catch (_) {
        checkbox.checked = false;
        showTermsSyncMessage(kind, '目前無法確認最新會員條款，請檢查網路後再試。');
        return false;
      }
    })();
    state.termsCheckPromise = pending;
    try {
      return await pending;
    } finally {
      if (state.termsCheckPromise === pending) state.termsCheckPromise = null;
    }
  }

  async function refreshTerms() {
    const fresh = await fetchLatestTermsSnapshot();
    updateTerms(fresh.terms);
    return fresh;
  }

  async function recoverLatestTerms(error) {
    const latest = error?.details?.terms;
    if (latest && typeof latest === 'object') {
      updateTerms(latest);
      return { terms: latest, consentRequired: Boolean(error?.details?.consentRequired) };
    }
    return await refreshTerms();
  }

  async function acceptRenewedTerms(event) {
    event.preventDefault();
    if (signupScopeExpired) return;
    const practice=nativeSignupPractice;
    if(practice&&(!practice.valid()||practice.completed||practice.kind!=='memberTerms'))return;
    els.renewTermsMessage.classList.add('hidden');
    if (!state.terms || !els.renewTermsAccepted.checked) {
      els.renewTermsMessage.textContent = '請閱讀並同意目前有效條款。';
      els.renewTermsMessage.classList.remove('hidden');
      return;
    }
    if(practice){practice.completed=true;renderNativeSignupGuide();return;}
    if (state.termsCheckPromise) {
      const stillCurrent = await state.termsCheckPromise;
      if (!stillCurrent || !els.renewTermsAccepted.checked) return;
    }
    els.renewTermsButton.disabled = true;
    const originalLabel=els.renewTermsButton.textContent;
    els.renewTermsButton.textContent='正在儲存條款同意紀錄…';
    const finishFeedback=window.AsyncActionFeedback?.begin('正在確認新版會員條款…');
    try {
      const preflight = await preflightTermsForWrite();
      if (preflight.changed) {
        els.renewTermsMessage.textContent = preflight.terms
          ? '會員條款已更新，已載入最新版本。請重新閱讀並勾選同意後再送出。'
          : '目前尚無有效會員條款，請聯繫管理員。';
        els.renewTermsMessage.classList.remove('hidden');
        return;
      }
      const result = await window.MemberSystem.request(state.config, 'member', state.idToken, 'user.member.terms.accept', {
        termsId:state.terms.id, termsVersion:state.terms.version, accepted:true
      });
      updateTerms(result.terms);
      state.profile = result.profile || state.profile;
      if (await returnAfterJoin(state.profile)) return;
      renderProfile(state.profile);
      setView('member');
      announceTourReady(state.profile);
    } catch (error) {
      if (error?.code === 'TERMS_VERSION_STALE') {
        try {
          const fresh = await recoverLatestTerms(error);
          els.renewTermsMessage.textContent = fresh?.terms
            ? '會員條款已更新，已載入最新版本。請重新閱讀並勾選同意後再送出。'
            : '目前尚無有效會員條款，請聯繫管理員。';
        } catch (_) {
          els.renewTermsMessage.textContent = '會員條款已更新，但最新內容載入失敗，請重新整理後再試。';
        }
      } else {
        els.renewTermsMessage.textContent = error?.message || '同意紀錄暫時無法儲存。';
      }
      els.renewTermsMessage.classList.remove('hidden');
    } finally { finishFeedback?.(); els.renewTermsButton.disabled = !state.terms; els.renewTermsButton.textContent=originalLabel; }
  }

  function setSaving(saving) { els.saveProfileButton.disabled = saving || state.profileSaveLocked || !state.terms; els.saveProfileButton.textContent = saving ? '加入中…' : state.profileSaveLocked ? '請重新整理確認' : state.phoneVerificationRequired ? '驗證手機並加入會員' : verifiedJoinReturn() ? '加入會員並返回原入口' : '加入會員並開啟會員卡'; }
  function showUncertainSaveMessage() { showMessage('無法確認資料是否已儲存。請先重新整理確認；在確認前請勿再次送出。'); els.refreshProfileButton.classList.remove('hidden'); els.saveProfileButton.disabled = true; els.saveProfileButton.textContent = '請重新整理確認'; }
  function clearJoinFieldError() {
    if (!joinFieldError) return;
    const {control,group,inline,oldInvalid}=joinFieldError;
    group.classList.remove('join-field-invalid');
    // A tutorial hint may have moved or closed since the error appeared.
    // Remove only the validation message from the current list of descriptions.
    const descriptions=(control.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id && id!==inline.id);
    if (descriptions.length) control.setAttribute('aria-describedby',descriptions.join(' '));
    else control.removeAttribute('aria-describedby');
    if (oldInvalid === null) control.removeAttribute('aria-invalid');
    else control.setAttribute('aria-invalid',oldInvalid);
    inline.remove();
    joinFieldError=null;
  }
  function clearJoinErrorOnEdit(event) {
    if (!joinFieldError?.group.contains(event.target)) return;
    const message=joinFieldError.message;
    clearJoinFieldError();
    if (els.profileFormMessage.textContent===message) hideMessage();
  }
  function showJoinFieldError(control,message) {
    if (control === els.profilePhoneSendCodeButton && control.disabled) control=els.profilePhone;
    clearJoinFieldError();
    showMessage(message);
    const group=control?.closest('.profile-field,.terms-box');
    if (!group) return;
    const inline=document.createElement('p');
    inline.id='profileInlineValidation';
    inline.className='join-field-validation';
    inline.textContent=message;
    group.append(inline);
    const oldDescription=control.getAttribute('aria-describedby');
    const oldInvalid=control.getAttribute('aria-invalid');
    control.setAttribute('aria-describedby',[oldDescription,inline.id].filter(Boolean).join(' '));
    control.setAttribute('aria-invalid','true');
    group.classList.add('join-field-invalid');
    joinFieldError={control,group,inline,oldInvalid,message};
    control.focus({preventScroll:true});
    group.scrollIntoView?.({block:'center',inline:'nearest',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
  }
  function showMessage(message) { els.profileFormMessage.textContent = message; els.profileFormMessage.classList.remove('hidden'); }
  function hideMessage() { els.profileFormMessage.textContent = ''; els.profileFormMessage.classList.add('hidden'); if (!state.profileSaveLocked) els.refreshProfileButton.classList.add('hidden'); }

  function openBirthdayPicker() {
    state.birthdayPicker.opener = document.activeElement;
    state.birthdayPicker.fields.set(els.profileBirthday.value);
    els.profileBirthdayPickerModal.classList.remove('hidden');
    els.profileBirthdayMonth.focus();
    if (nativeSignupPractice) renderNativeSignupGuide();
  }

  function closeBirthdayPicker() {
    if (els.profileBirthdayPickerModal.classList.contains('hidden')) return;
    els.profileBirthdayPickerModal.classList.add('hidden');
    if (state.birthdayPicker.opener instanceof HTMLElement && document.contains(state.birthdayPicker.opener)) state.birthdayPicker.opener.focus();
    state.birthdayPicker.opener = null;
    if (nativeSignupPractice) renderNativeSignupGuide();
  }

  function confirmBirthdayPicker() {
    const value = state.birthdayPicker.fields.read();
    if (value === null || els.confirmProfileBirthdayPicker.disabled) return;
    els.profileBirthday.value = value;
    els.profileBirthday.dispatchEvent(new Event('input', { bubbles: true }));
    closeBirthdayPicker();
  }

  function updateBirthdayInputDisplay() {
    const value = window.MemberBirthday.format(els.profileBirthday.value);
    els.profileBirthdayDisplay.textContent = value || '選擇月、日';
    els.profileBirthdayDisplay.classList.toggle('has-value', Boolean(value));
  }

  function safeTierStyle(value) { const styleKey = String(value || '').trim(); return MEMBER_TIER_STYLE_KEYS.includes(styleKey) ? styleKey : 'forest'; }

  function setView(view) {
    if(view==='member'&&state.config?.business&&!state.config.grantedFeatures?.membership){
      els.memberPass.hidden=true;els.membershipProgress.hidden=true;
      if(!document.getElementById('businessJoined')){
        const section=document.createElement('section');section.id='businessJoined';section.className='panel';
        const title=document.createElement('h2');title.textContent='會員加入已完成';section.append(title);
        for(const [feature,path,label]of [['points','points','集點卡'],['events','event','票卷'],['calendar','calendar','活動日曆'],['booking','booking','預約']])if(state.config.grantedFeatures[feature]){const a=document.createElement('a');a.href='../'+path+'/?business='+encodeURIComponent(state.config.business);a.textContent='前往'+label;a.className='button';section.append(a);}
        els.memberView.prepend(section);
      }
    }
    if (view === 'member' && !cardOpenRecorded && document.visibilityState !== 'hidden' && (!state.config?.business||state.config.grantedFeatures?.membership)) {
      cardOpenRecorded = true;
      void window.MemberSystem.request(state.config,'member',state.idToken,'user.member.card.open').catch(() => { cardOpenRecorded = false; });
    }
    els.loadingView.classList.toggle('hidden', view !== 'loading');
    els.errorView.classList.toggle('hidden', view !== 'error');
    els.profileSetupView.classList.toggle('hidden', view !== 'profileSetup');
    els.termsRenewView.classList.toggle('hidden', view !== 'termsRenew');
    els.memberView.classList.toggle('hidden', view !== 'member');
  }

  function startLoginProgress(status, ceiling) {
    stopLoginProgress();
    const maximum = Math.max(loginProgressValue, Math.min(98, Number(ceiling) || loginProgressValue));
    setLoginProgress(loginProgressValue, status);
    loginProgressTimer = window.setInterval(() => {
      const remaining = maximum - loginProgressValue;
      if (remaining <= 0) return stopLoginProgress();
      setLoginProgress(Math.min(maximum, loginProgressValue + Math.max(1, Math.ceil(remaining * .12))), status);
    }, LOGIN_PROGRESS_TICK_MS);
  }

  function stopLoginProgress() {
    if (loginProgressTimer !== null) window.clearInterval(loginProgressTimer);
    loginProgressTimer = null;
  }

  function completeLoginProgress(status) {
    stopLoginProgress();
    // 資料就緒便交還操作，不讓裝飾性動畫阻塞主要畫面。
    setLoginProgress(100, status);
    return Promise.resolve();
  }

  function setLoginProgress(value, status) {
    const progress = Math.max(loginProgressValue, Math.max(0, Math.min(100, Math.round(Number(value) || 0))));
    loginProgressValue = progress;
    els.loadingProgress.setAttribute('aria-valuenow', String(progress));
    els.loadingProgress.setAttribute('aria-valuetext', `${progress}%`);
    els.loadingProgressBar.style.width = `${progress}%`;
    els.loadingProgressText.textContent = `${progress}%`;
    if (status) els.loadingStatus.textContent = status;
  }

  function showError(error) {
    const code = error && error.code;
    els.errorTitle.textContent = code === 'SYSTEM_MAINTENANCE' ? '系統維護中' : code === 'CONFIG_ERROR' ? '系統尚未完成設定' : '會員卡暫時無法載入';
    els.errorMessage.textContent = error && error.message ? error.message : '請稍後重新整理再試。';
    setView('error');
  }
})();
