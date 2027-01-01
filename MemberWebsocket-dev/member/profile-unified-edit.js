// One optional control shared by enrollment and the existing profile editor.
// Do not persist drafts outside this page or use labels as technician IDs.
(() => {
  'use strict';
  const fields = ['joinPreferredTechnicians', 'editPreferredTechnicians'];
  const owners = new WeakMap();
  const scope = profile => JSON.stringify([
    profile?.lineUserId, window.BusinessContext?.slug, window.BusinessContext?.generation,
  ]);
  const available = () => window.BusinessContext?.allows?.('booking') !== false &&
    window.BusinessContext?.allows?.('membership') !== false;

  function render(id, choices, profile) {
    const field = document.getElementById(id);
    if (!field) return;
    const list = field.querySelector('.preferred-technician-list');
    field.hidden = true;
    list.replaceChildren();
    owners.delete(field);
    if (!profile?.lineUserId || !Array.isArray(choices) || !available()) return;
    const seen = new Set();
    for (const choice of choices) {
      if (typeof choice?.technicianId !== 'string' || !choice.technicianId || seen.has(choice.technicianId) ||
          typeof choice.name !== 'string' || !choice.name.trim()) continue;
      seen.add(choice.technicianId);
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = choice.technicianId;
      input.defaultChecked = choice.preferred === true;
      const name = document.createElement('span');
      name.textContent = choice.name;
      if (choice.exclusive === true) {
        const badge = document.createElement('small');
        badge.textContent = '會員專屬技師';
        name.append(' ', badge);
      }
      label.append(input, name);
      list.append(label);
    }
    if (list.childElementCount) {
      owners.set(field, scope(profile));
      field.hidden = false;
    }
  }

  function changes(id, profile) {
    const field = document.getElementById(id);
    if (!field || field.hidden || owners.get(field) !== scope(profile) || !available()) return {};
    const inputs = [...field.querySelectorAll('input')];
    // Omission preserves the original settings for cached clients, incomplete
    // reads and unrelated profile edits. An explicit [] clears a real selection.
    if (!inputs.some(input => input.checked !== input.defaultChecked)) return {};
    return { preferredTechnicianIds: inputs.filter(input => input.checked).map(input => input.value) };
  }

  const clear = () => fields.forEach(id => render(id));
  window.addEventListener('member:access-ended', clear);
  window.addEventListener('business:features-changed', event => {
    const features = event.detail?.features;
    if (features?.booking === false || features?.membership === false) clear();
  });
  window.MemberTechnicianPreferences = Object.freeze({ render, changes });
})();

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const val = id => String($(id)?.value || '').trim();
  const request = (action, payload = {}) => {
    const system = window.MemberSystem;
    const session = system?.getSession?.('member');
    if (!session) throw new Error('請先完成會員登入。');
    return system.request(session.config, 'member', session.idToken, action, payload);
  };
  let profile = null, saving = false, uncertain = false, sentPhone = '', sending = false, opener = null;
  let practice = null, birthdayPicker, profileLoaded = false;
  let hasLegacyControls = false;
  let profileScope = '', ownerVersion = 0, phoneVersion = 0;
  const birthdayError = '請選擇完整的生日月日，或清空月份。';
  const workingProfile = () => practice?.sample || profile;
  // Only the editable fields are synthetic. SMS rules follow the live profile.
  const smsPolicyKey = () => {
    const codes = profile?.phoneVerificationCountryCodes;
    return JSON.stringify([profile?.phoneVerificationRequired === true, Array.isArray(codes) ? [...new Set(codes)].sort() : null]);
  };
  const markSmsRegions = () => window.MemberPhone?.markSmsRegions?.($('allProfileCountryCode'),
    profile?.phoneVerificationRequired, profile?.phoneVerificationCountryCodes);
  const scopeKey = (member = profile) => {
    const session = window.MemberSystem?.getSession?.('member');
    return JSON.stringify([session?.idToken || '',session?.config?.business || '',window.BusinessContext?.slug || '',window.BusinessContext?.generation || 0,member?.lineUserId || '']);
  };
  const practiceValid = () => Boolean(practice && practice.scope === scopeKey() && practice.scopeValid() && profile?.profileComplete && !locked(profile) && !document.body.hasAttribute('data-member-idle-locked'));
  // Read the same example and verification state as save(). No validation,
  // SMS, or submission is triggered by the guide.
  function practiceStep() {
    if (!practiceValid() || $('allProfileEditModal').classList.contains('hidden')) return;
    const {sample,completed,otpSentTo}=practice;
    if (completed) return ['closeAllProfileEditButton','模擬修改完成。關閉後繼續練習，會員資料不會變更。'];
    if (!val('allProfileSurname') || val('allProfileSurname').length>40) return ['allProfileSurname','請填寫示例姓氏，不要輸入真實個資。'];
    if (!val('allProfileSalutation')) return ['allProfileSalutation','選擇示例稱謂。'];
    const birthday=birthdayPicker.read();
    if (birthday===null) return ['allProfileBirthdayDay',birthdayError];
    const phone=phoneValue(), changed=phone!==normalize(sample.phone);
    if (!phone) return ['allProfilePhone','請選擇區碼並輸入格式正確的示例電話。'];
    if (!changed && val('allProfileSurname')===sample.surname && birthday===sample.birthday && val('allProfileSalutation')===sample.salutation)
      return ['allProfileSurname','第 1 步・把示例姓氏改成「林」，或修改其他示例欄位。'];
    if (changed && profile.phoneVerificationRequired===true) {
      if (window.MemberPhone?.smsValidationMessage?.(phone,profile.phoneVerificationCountryCodes))
        return ['allProfilePhone','改用此店支援的區碼及有效示例電話。'];
      if (otpSentTo!==phone) return ['allProfileSendCodeButton','新電話需驗證。按下按鈕取得練習碼，不會發送簡訊。'];
      if (val('allProfileOtpCode')!=='123456') return ['allProfileOtpCode','輸入練習碼 123456。更改號碼後要重新取得。'];
    }
    if (val('allProfileReason').length<5 || val('allProfileReason').length>500) return ['allProfileReason','第 2 步・填寫 5 至 500 字的示例原因，例如「練習修改資料」。'];
    return ['saveAllProfileEditButton','第 3 步・核對後按「確認全部修改」。這次只會模擬儲存。'];
  }
  function startPractice(scopeValid, onComplete) {
    if(practice || !window.MemberSystem?.getSession?.('member')?.idToken || document.body.hasAttribute('data-member-idle-locked') || typeof scopeValid !== 'function' || !scopeValid() || !profile?.profileComplete || locked(profile) || saving || uncertain || sending || !$('allProfileEditModal').classList.contains('hidden')) return false;
    const fields = [...$('allProfileEditForm').querySelectorAll('input,select,textarea,button')].map(el=>({el,value:el.value,disabled:el.disabled,text:el.tagName==='BUTTON'?el.textContent:null}));
    const messages = ['allProfileEditMessage','allProfileOtpMessage','allProfileVerification'].map(id=>({el:$(id),text:id==='allProfileVerification'?null:$(id).textContent,className:$(id).className}));
    practice={scope:scopeKey(),scopeValid,onComplete,fields,messages,birthday:birthdayPicker.read(),completed:false,otpSentTo:'',
      sample:{surname:'示例',salutation:'mr',birthday:'01-01',phone:'+886912000000'}};
    return true;
  }
  function stopPractice(restore=true) {
    const previous=practice;if(!previous)return;
    practice=null;
    const same=previous.scope===profileScope && profileScope===scopeKey();
    $('allProfileEditModal').classList.add('hidden');document.body.classList.remove('profile-modal-open');
    if(same){for(const {el,value,disabled,text} of previous.fields){el.value=value;el.disabled=disabled;if(text!==null)el.textContent=text;}
      for(const {el,text,className} of previous.messages){if(text!==null)el.textContent=text;el.className=className;}}
    else{for(const {el,disabled,text} of previous.fields){if(el.tagName!=='BUTTON')el.value='';else if(text!==null)el.textContent=text;el.disabled=disabled;}message('');$('allProfileOtpMessage').textContent='';$('allProfileVerification').classList.add('hidden');}
    birthdayPicker.set(same ? previous.birthday : '');
    if (same) window.MemberPhone?.renderSmsCooldownButton?.($('allProfileSendCodeButton'),
      sentPhone ? '重新發送驗證碼' : '發送新電話驗證碼');
    if(restore&&same&&opener instanceof HTMLElement&&document.contains(opener))opener.focus();opener=null;status();window.NativePagePractice?.refresh?.();
  }
  const invalidPractice = () => { if(practice&&!practiceValid()){stopPractice(false);return true;}return false; };
  const normalize = phone => window.MemberPhone?.normalizeStored?.(phone) || String(phone || '').trim();
  function phoneValue() {
    const country = val('allProfileCountryCode'), number = val('allProfilePhone');
    const stored = normalize(workingProfile()?.phone);
    if (hasLegacyControls ? $('allProfilePhoneFields').classList.contains('hidden') : !country && number === stored) {
      return stored;
    }
    return window.MemberPhone?.compose?.(country, number) || '';
  }
  const editAt = p => p?.profileNextEditableAt || '';
  const locked = p => Boolean(p?.profileComplete && editAt(p) && Date.parse(editAt(p)) > Date.now());
  const dateLabel = iso => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  function status() {
    const button = $('editAllProfileButton'), hint = $('profileEditLockStatus');
    if (!button || !hint) return;
    button.disabled = !profile?.profileComplete || locked(profile) || saving || uncertain;
    hint.textContent = !profile?.profileComplete ? '請先完成會員申請。'
      : locked(profile) ? '確認後 14 天不可修改，最早可於 ' + dateLabel(editAt(profile)) + ' 再次修改。'
      : '可一次修改會員資料，確認後 14 天內無法再次修改。';
  }
  function message(text) {
    const el = $('allProfileEditMessage');
    el.textContent = String(text || '');
    el.classList.toggle('hidden', !text);
  }
  function busy(on) {
    saving = on;
    const disabled = on || (!practice && !profileLoaded);
    $('allProfileEditForm').querySelectorAll('input, select, textarea, button').forEach(el => { el.disabled = disabled; });
    $('allProfileBirthdayDay').disabled = disabled || !$('allProfileBirthdayMonth').value;
    $('closeAllProfileEditButton').disabled = on;
    $('cancelAllProfileEditButton').disabled = on;
    $('saveAllProfileEditButton').disabled = disabled || uncertain;
    $('saveAllProfileEditButton').textContent = on ? '確認中…' : uncertain ? '請重新整理確認' : '確認全部修改';
    status();
  }
  function clearPracticeCode() {
    practice.otpSentTo = '';
    $('allProfileOtpCode').value = '';
    $('allProfileOtpMessage').textContent = '';
  }
  // Access can end before the old session is removed. Invalidate pending work even
  // if the same member signs in again before an earlier response arrives.
  function discardEditor() {
    ownerVersion++;
    profileScope = '';
    profile = null;
    stopPractice(false);
    if (!$('allProfileEditModal').classList.contains('hidden')) {
      $('allProfileEditModal').classList.add('hidden');
      document.body.classList.remove('profile-modal-open');
    }
    opener = null;
    profileLoaded = sending = uncertain = false;
    fill({});
    window.MemberPhone?.pauseSmsCountdown?.($('allProfileSendCodeButton'));
    message('');
    busy(false);
  }
  function ownsEditor(version) {
    if (version !== ownerVersion || !profileScope) return false;
    if (profileScope === scopeKey() && !document.body.hasAttribute('data-member-idle-locked')) return true;
    discardEditor();
    return false;
  }
  function updateProfile(event) {
    const next = event?.detail?.profile;
    if (!next?.profileComplete || next.membershipRequired) return discardEditor();
    if (profileScope && profileScope !== scopeKey(next)) discardEditor();
    const previousPhone = normalize(profile?.phone);
    const keep = !practice && profileLoaded && phoneValue() === previousPhone;
    profile = next;
    profileScope = scopeKey();
    if (practice && !practiceValid()) return stopPractice(false);
    const editing = !$('allProfileEditModal').classList.contains('hidden');
    if (editing && !practice && profileLoaded && !saving) {
      // Refresh the policy for both regular and retained numbers without replacing the draft.
      if (keep && previousPhone !== normalize(profile.phone)) fillPhone(profile);
      else if (hasLegacyControls && !$('allProfileLegacyContact').classList.contains('hidden')) {
        $('allProfileStoredPhone').textContent = normalize(profile?.phone);
      }
      if (sentPhone && (!profile?.phoneVerificationRequired ||
          window.MemberPhone?.smsValidationMessage?.(sentPhone, profile.phoneVerificationCountryCodes))) sentPhone = '';
      markSmsRegions();
      refreshPhone();
    }
    if (practice && editing) {
      const policy = smsPolicyKey();
      if (practice.smsPolicy !== policy) {
        practice.smsPolicy = policy;
        clearPracticeCode();
        markSmsRegions();
        if (!practice.completed) message('教學模式・簡訊驗證設定已更新，請確認新號碼的驗證要求。');
        refreshPhone();
      }
    }
    status();
  }
  function refreshPhone() {
    const next = phoneValue();
    if(practice){
      if(invalidPractice())return;
      if(practice.otpSentTo!==next)clearPracticeCode();
      const changed=Boolean(next&&next!==normalize(practice.sample.phone));
      $('allProfileVerification').classList.toggle('hidden',!(changed&&profile.phoneVerificationRequired===true));
      window.MemberPhone?.pauseSmsCountdown?.($('allProfileSendCodeButton'));
      $('allProfileSendCodeButton').disabled=practice.completed;
      $('allProfileSendCodeButton').textContent=practice.otpSentTo?'重新發送驗證碼':'發送新電話驗證碼';
      return;
    }
    if (sentPhone !== next) {
      sentPhone = ''; $('allProfileOtpCode').value = '';
      $('allProfileOtpMessage').textContent = '';
    }
    const changed = Boolean(next && next !== normalize(profile?.phone));
    $('allProfileVerification').classList.toggle('hidden', !(changed && profile?.phoneVerificationRequired === true));
    if (!sending) window.MemberPhone?.renderSmsCooldownButton?.($('allProfileSendCodeButton'),
      sentPhone ? '重新發送驗證碼' : '發送新電話驗證碼');
  }
  function retainPhone(keep) {
    $('allProfilePhoneFields').classList.toggle('hidden', keep);
    $('allProfileCountryCode').required = !keep;
    $('allProfilePhone').required = !keep;
    $('allProfileChangePhone').textContent = keep ? '更換電話' : '保留原電話';
    $('allProfileChangePhone').setAttribute('aria-expanded', String(!keep));
  }
  function fill(p, choices) {
    window.MemberTechnicianPreferences.render('editPreferredTechnicians', choices, p);
    $('allProfileSurname').value = String(p.surname || '');
    $('allProfileSalutation').value = String(p.salutation || '');
    birthdayPicker.set(p.birthday);
    fillPhone(p);
    $('allProfileReason').value = '';
    if (practice) {
      practice.smsPolicy = smsPolicyKey();
      clearPracticeCode();
    } else {
      sentPhone = '';
      $('allProfileOtpCode').value = '';
      $('allProfileOtpMessage').textContent = '';
    }
    refreshPhone();
  }
  function fillPhone(p) {
    const country = $('allProfileCountryCode');
    const parts = window.MemberPhone?.splitForSelect?.(p.phone, country)
      || window.MemberPhone?.split?.(p.phone, p.phone ? '' : '+886') || { countryCode: '+886', localNumber: p.phone || '' };
    // A cached helper can return a prefix the current menu no longer offers.
    country.value = parts.countryCode;
    const legacy = hasLegacyControls && !country.value && Boolean(parts.localNumber);
    if (hasLegacyControls) {
      $('allProfileLegacyContact').classList.toggle('hidden', !legacy);
      $('allProfileStoredPhone').textContent = legacy ? normalize(p.phone) : '';
      retainPhone(legacy);
    } else {
      // The older form has no keep button. A blank prefix only preserves the exact stored value.
      country.required = Boolean(country.value) || !normalize(p.phone);
    }
    markSmsRegions();
    $('allProfilePhone').value = legacy ? '' : parts.localNumber;
  }
  async function open(event) {
    const owner = ownerVersion;
    if (!ownsEditor(owner)) return;
    if (saving || uncertain || locked(profile)) return;
    if(invalidPractice()) return;
    window.MemberTechnicianPreferences.render('editPreferredTechnicians');
    opener = event.currentTarget;
    $('allProfileEditModal').classList.remove('hidden');
    document.body.classList.add('profile-modal-open');
    if(practice){busy(false);fill(practice.sample);message('教學模式・請修改示例資料，完成原因及需要的驗證，再確認修改，不會改動真實資料。');$('allProfileSurname').focus();return;}
    // An empty birthday is a valid deletion. Never submit a stale draft if this read fails.
    profileLoaded = false;
    busy(true);
    message('正在確認最新會員資料…');
    try {
      const data = await request('user.member.bootstrap', { view: 'profile-edit' });
      if (!ownsEditor(owner) || $('allProfileEditModal').classList.contains('hidden')) return;
      if (scopeKey(data.profile) !== profileScope) return discardEditor();
      profile = data.profile;
      status();
      if (!profile?.profileComplete) return message('請先完成會員申請。');
      if (locked(profile)) return message('資料已鎖定至 ' + dateLabel(editAt(profile)) + '。');
      fill(profile, data.technicianChoices);
      profileLoaded = true;
      message('');
    } catch (e) { if (ownsEditor(owner)) message(e?.message || '無法讀取會員資料。'); }
    finally { if (ownsEditor(owner)) busy(false); }
    if (ownsEditor(owner) && profileLoaded) $('allProfileSurname').focus();
  }
  function close() {
    if(practice){stopPractice();return;}
    if (saving || $('allProfileEditModal').classList.contains('hidden')) return;
    phoneVersion++;
    $('allProfileEditModal').classList.add('hidden');
    document.body.classList.remove('profile-modal-open');
    message('');
    if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
    opener = null;
  }
  async function sendCode() {
    const owner = ownerVersion, attempt = phoneVersion;
    if (!ownsEditor(owner)) return;
    if (!practice && !profileLoaded) return;
    if(invalidPractice()||$('allProfileEditModal').classList.contains('hidden')||saving||sending||locked(profile)||(!practice&&(window.MemberPhone?.smsCooldownRemaining?.()||0)>0))return;
    const next = phoneValue();
    if (!next || next === normalize(workingProfile()?.phone)) return message('請先填寫需要變更的新電話號碼。');
    if (practice && (practice.completed || profile.phoneVerificationRequired !== true)) return;
    const smsError = window.MemberPhone?.smsValidationMessage?.(next, profile?.phoneVerificationCountryCodes);
    if (smsError) return message(smsError);
    if (practice) {
      practice.otpSentTo = next;
      $('allProfileOtpCode').value = '';
      $('allProfileOtpMessage').textContent = '教學：練習驗證碼 123456（未發送真簡訊）。';
      message('');
      refreshPhone();
      return;
    }
    sending = true; message('');
    $('allProfileSendCodeButton').disabled = true;
    const finish = window.AsyncActionFeedback?.begin?.('正在發送新電話驗證碼…');
    try {
      const result = await request('user.member.phone.send', { phone: next });
      if (!ownsEditor(owner)) return;
      if (result?.sent) window.MemberPhone?.rememberSmsCooldown?.(result.retryAfterSeconds);
      if (attempt === phoneVersion && phoneValue() === next && profile?.phoneVerificationRequired &&
          !window.MemberPhone?.smsValidationMessage?.(next, profile.phoneVerificationCountryCodes)) {
        sentPhone = next;
        $('allProfileOtpCode').value = '';
        $('allProfileOtpMessage').textContent = '簡訊已發送，請輸入 6 位數驗證碼。';
      }
    } catch (e) {
      if (!ownsEditor(owner)) return;
      if (e?.code === 'PHONE_VERIFY_COOLDOWN') window.MemberPhone?.rememberSmsCooldown?.(e?.details?.retryAfterSeconds);
      if (attempt === phoneVersion) message(e?.message || '暫時無法確認驗證碼是否送出，請稍後再試。');
    } finally {
      finish?.();
      if (ownsEditor(owner)) { sending = false; refreshPhone(); }
    }
  }
  async function save(event) {
    event.preventDefault();
    const owner = ownerVersion;
    if (!ownsEditor(owner)) return;
    if (!practice && !profileLoaded) return;
    if (invalidPractice()||$('allProfileEditModal').classList.contains('hidden')||saving||uncertain||!profile||locked(profile)||practice?.completed) return;
    const working=workingProfile();
    const surname = val('allProfileSurname'), salutation = val('allProfileSalutation');
    const birthday = birthdayPicker.read(), phone = phoneValue(), reason = val('allProfileReason');
    if (!surname || surname.length > 40 || !['mr','ms'].includes(salutation)) return message('請填寫正確的姓氏與性別。');
    if (birthday === null) {
      $('allProfileBirthdayDay').focus();
      return message(birthdayError);
    }
    if (!phone) return message('電話格式錯誤。');
    const preferences = window.MemberTechnicianPreferences.changes('editPreferredTechnicians', profile);
    const phoneChanged = phone !== normalize(working.phone);
    if (surname === String(working.surname || '').trim() && salutation === String(working.salutation || '')
      && birthday === window.MemberBirthday.normalize(working.birthday) && !phoneChanged && !preferences.preferredTechnicianIds) return message('資料沒有變更，不必重新確認。');
    if (reason.length < 5 || reason.length > 500) return message('請填寫 5～500 字的再次修改原因。');
    const otpCode = val('allProfileOtpCode');
    const needsCode = phoneChanged && profile.phoneVerificationRequired === true;
    const smsError = needsCode && window.MemberPhone?.smsValidationMessage?.(phone, profile.phoneVerificationCountryCodes);
    if (smsError) return message(smsError);
    if (needsCode && ((practice?practice.otpSentTo:sentPhone) !== phone || !/^\d{6}$/.test(otpCode))) {
      return message('更換電話必須先完成新號碼的簡訊驗證。');
    }
    if(practice){
      if(needsCode&&otpCode!=='123456')return message('教學：請輸入正確練習驗證碼 123456。');
      practice.completed=true;message('模擬修改完成。沒有更新會員資料、操作紀錄或14天限制。請關閉結束。');
      $('saveAllProfileEditButton').disabled=true;$('allProfileSendCodeButton').disabled=true;practice.onComplete?.();return;
    }
    message(''); busy(true);
    const finish = window.AsyncActionFeedback?.begin?.('正在確認會員資料修改…');
    try {
      const result = await request('user.member.profile.save', { surname, salutation, birthday, phone, reason, ...preferences,
        ...(phoneChanged && profile.phoneVerificationRequired === true ? { otpCode } : {}) });
      if (!ownsEditor(owner)) return;
      if (scopeKey(result.profile) !== profileScope) return discardEditor();
      profile = result.profile;
      window.dispatchEvent(new CustomEvent('member-profile-updated', { detail: { profile } }));
      busy(false); close();
    } catch (e) {
      if (!ownsEditor(owner)) return;
      if (e?.code === 'API_RESPONSE_UNCERTAIN' || e?.code === 'PROFILE_SAVE_UNAVAILABLE') {
        uncertain = true;
        message('無法確認資料是否已儲存。請重新整理確認，勿重複送出。');
      } else {
        message(e?.message || '修改失敗，請稍後再試。');
        if (e?.code === 'MEMBER_PROFILE_COOLDOWN' && e?.details?.nextEditableAt) {
          profile = { ...profile, profileNextEditableAt: e.details.nextEditableAt };
        }
      }
    } finally { finish?.(); if (ownsEditor(owner)) busy(false); }
  }
  window.addEventListener('DOMContentLoaded', () => {
    const codes = $('phoneEditCountryCode');
    if (codes) $('allProfileCountryCode').replaceChildren(...Array.from(codes.options, x => x.cloneNode(true)));
    birthdayPicker = window.MemberBirthday.picker($('allProfileBirthdayMonth'), $('allProfileBirthdayDay'),
      $('allProfileBirthdayMessage'), value => {
        if (value !== null && $('allProfileEditMessage').textContent === birthdayError) message('');
      });
    $('editAllProfileButton').addEventListener('click', open);
    $('allProfileEditForm').addEventListener('submit', save);
    $('closeAllProfileEditButton').addEventListener('click', close);
    $('cancelAllProfileEditButton').addEventListener('click', close);
    $('allProfileSendCodeButton').addEventListener('click', sendCode);
    // Cached HTML can still contain the original country/phone pair without the retention UI.
    hasLegacyControls = ['allProfileLegacyContact','allProfileStoredPhone','allProfilePhoneFields','allProfileChangePhone'].every($);
    const phoneEdited = () => { phoneVersion++; refreshPhone(); };
    if (hasLegacyControls) $('allProfileChangePhone').addEventListener('click', () => {
      if ($('allProfileLegacyContact').classList.contains('hidden')) return;
      const keep = !$('allProfilePhoneFields').classList.contains('hidden');
      retainPhone(keep);
      $('allProfileCountryCode').value = keep ? '' : '+886';
      $('allProfilePhone').value = '';
      phoneEdited();
      message('');
      if (!keep) $('allProfileCountryCode').focus();
    });
    $('allProfilePhone').addEventListener('input', phoneEdited);
    $('allProfileCountryCode').addEventListener('change', phoneEdited);
    $('allProfileEditModal').addEventListener('click', event => { if (event.target === $('allProfileEditModal')) close(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    window.addEventListener('member-profile-ready', updateProfile);
    window.addEventListener('member-profile-updated', updateProfile);
    {
       window.MemberNativeProfilePractice=Object.freeze({practiceStep,start:startPractice,stop:stopPractice,active:()=>Boolean(practice),canEnter:()=>!saving&&!uncertain&&!sending&&$('allProfileEditModal').classList.contains('hidden')});
      window.addEventListener('member:access-ended',discardEditor);
      window.addEventListener('business:features-changed',event=>{
        if (event.detail?.features?.membership === false || profileScope !== scopeKey()) discardEditor();
        else stopPractice(false);
      });
      window.addEventListener('pagehide',()=>stopPractice(false));
    }
    window.addEventListener('focus', status);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) status(); });
    status();
  });
})();
