(() => {
  'use strict';

  // An empty birthday is deliberate. null means a partial or invalid value.
  // Only legacy full dates carry a year. The yearless calendar includes Feb 29.
  const daysInMonth = (month, year = 2000) => new Date(Date.UTC(year, month, 0)).getUTCDate();
  function normalize(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const match = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(raw);
    if (!match) return null;
    const [, year, month, day] = match;
    if (year && (Number(year) < 1900 || raw > new Date().toISOString().slice(0, 10))) return null;
    if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > daysInMonth(month, year)) return null;
    return month + '-' + day;
  }

  function format(value) {
    const birthday = normalize(value);
    if (!birthday) return '';
    const [month, day] = birthday.split('-').map(Number);
    return month + '月' + day + '日';
  }

  // Use the same month/day rules in signup, the unified form and the old dialog.
  function picker(month, day, feedback, onChange) {
    const options = (count, unit) => Array.from({length: count}, (_, i) =>
      new Option((i + 1) + ' ' + unit, String(i + 1).padStart(2, '0')));
    month.replaceChildren(new Option('不填寫', ''), ...options(12, '月'));
    function read() {
      return month.value || day.value ? normalize(month.value + '-' + day.value) : '';
    }
    function update(cleared = false) {
      const value = read();
      feedback.textContent = cleared ? '這個月份沒有原本的日期，請重新選擇。'
        : value === null ? '請選擇日期，或將月份改為「不填寫」。' : '';
      onChange?.(value);
    }
    function fillDays(wanted) {
      const count = month.value ? daysInMonth(month.value) : 0;
      day.replaceChildren(new Option(count ? '選擇日期' : '先選月份', ''), ...options(count, '日'));
      day.disabled = month.disabled || !count;
      if (wanted && Number(wanted) <= count) day.value = wanted;
      update(Boolean(count && wanted && !day.value));
    }
    function set(value) {
      const [mm, dd] = (normalize(value) || '').split('-');
      month.value = mm;
      fillDays(dd);
    }
    month.addEventListener('change', () => fillDays(day.value));
    day.addEventListener('change', () => update());
    set('');
    return { set, read };
  }

  window.MemberBirthday = Object.freeze({ normalize, format, picker });

  let opener = null;
  let saving = false;
  let uncertain = false;
  let currentProfile = null;
  let editPicker;

  window.addEventListener('DOMContentLoaded', () => {
    const month = document.getElementById('birthdayEditMonth');
    if (!month) return;
    editPicker = picker(month, document.getElementById('birthdayEditDay'),
      document.getElementById('birthdayEditHint'), value => {
        document.getElementById('saveBirthdayEditButton').disabled = saving || uncertain || !currentProfile || value === null;
      });
    document.getElementById('editBirthdayButton')?.addEventListener('click', openBirthdayModal);
    document.getElementById('closeBirthdayEditButton')?.addEventListener('click', closeBirthdayModal);
    document.getElementById('cancelBirthdayEditButton')?.addEventListener('click', closeBirthdayModal);
    document.getElementById('saveBirthdayEditButton')?.addEventListener('click', saveBirthday);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeBirthdayModal();
    });
    window.addEventListener('member-profile-ready', (event) => {
      const profile = event?.detail?.profile;
      if (profile && typeof profile === 'object') currentProfile = profile;
    });
  });

  async function openBirthdayModal(event) {
    const modal = document.getElementById('birthdayEditModal');
    if (!modal || uncertain || saving) return;
    opener = event?.currentTarget || document.activeElement;
    modal.classList.remove('hidden');
    document.body.classList.add('profile-modal-open');
    showMessage('正在準備會員資料…');

    try {
      const profile = await ensureCurrentProfile();
      editPicker.set(profile.birthday);
      hideMessage();
      if (!modal.classList.contains('hidden')) document.getElementById('birthdayEditMonth')?.focus();
    } catch (error) {
      editPicker.set('');
      showMessage(error?.message || '會員資料尚未準備完成，請重新整理後再試。');
    }
  }

  function closeBirthdayModal() {
    const modal = document.getElementById('birthdayEditModal');
    if (!modal || modal.classList.contains('hidden') || saving) return;
    modal.classList.add('hidden');
    hideMessage();
    if (document.getElementById('honorificEditModal')?.classList.contains('hidden') &&
        document.getElementById('phoneEditModal')?.classList.contains('hidden')) {
      document.body.classList.remove('profile-modal-open');
    }
    if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
    opener = null;
  }

  async function saveBirthday() {
    if (saving || uncertain || !currentProfile || document.getElementById('birthdayEditModal').classList.contains('hidden')) return;
    const birthday = editPicker.read();
    if (birthday === null) return showMessage('請選擇完整的生日月日，或清空月份。');

    setSaving(true);
    hideMessage();
    try {
      const result = await requestProfile('user.member.profile.save', { birthday });
      const profile = result.profile || { ...currentProfile, birthday };
      publishProfile(profile);
      editPicker.set(profile.birthday);
      setSaving(false);
      closeBirthdayModal();
    } catch (error) {
      uncertain = error?.code === 'API_RESPONSE_UNCERTAIN' || error?.code === 'PROFILE_SAVE_UNAVAILABLE';
      showMessage(uncertain
        ? '無法確認生日是否已儲存。請關閉視窗後重新整理確認；系統不會自動重送。'
        : error?.message || '生日暫時無法儲存，請稍後再試。');
      setSaving(false);
    }
  }

  async function ensureCurrentProfile() {
    if (currentProfile && typeof currentProfile === 'object') return currentProfile;
    const result = await requestProfile('user.member.bootstrap');
    const profile = result?.profile && typeof result.profile === 'object' ? result.profile : null;
    if (!profile) throw new Error('會員資料尚未準備完成，請重新整理後再試。');
    currentProfile = profile;
    return profile;
  }

  function requestProfile(action, payload = {}) {
    const system = window.MemberSystem;
    if (!system || typeof system.getSession !== 'function' || typeof system.request !== 'function') {
      throw new Error('會員系統尚未準備完成。');
    }
    const session = system.getSession('member');
    if (!session) throw new Error('登入尚未完成，請重新整理後再試。');
    return system.request(session.config, 'member', session.idToken, action, payload);
  }

  function publishProfile(profile) {
    if (!profile || typeof profile !== 'object') return;
    currentProfile = profile;
    const updatedBirthday = normalize(profile.birthday) || '';
    const display = document.getElementById('memberBirthday');
    if (display) display.textContent = format(updatedBirthday) || '未填寫';
    const setupInput = document.getElementById('profileBirthday');
    if (setupInput && setupInput.value !== updatedBirthday) {
      setupInput.value = updatedBirthday;
      setupInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    window.dispatchEvent(new CustomEvent('member-profile-updated', { detail: { profile } }));
  }

  function setSaving(value) {
    saving = value;
    const saveButton = document.getElementById('saveBirthdayEditButton');
    const month = document.getElementById('birthdayEditMonth');
    saveButton.disabled = value || uncertain || editPicker.read() === null;
    saveButton.textContent = value ? '儲存中…' : uncertain ? '請重新整理確認' : '儲存';
    document.getElementById('cancelBirthdayEditButton').disabled = value;
    document.getElementById('closeBirthdayEditButton').disabled = value;
    month.disabled = value;
    document.getElementById('birthdayEditDay').disabled = value || !month.value;
  }

  function showMessage(message) {
    const element = document.getElementById('birthdayEditMessage');
    if (!element) return;
    element.textContent = String(message || '');
    element.classList.remove('hidden');
  }

  function hideMessage() {
    const element = document.getElementById('birthdayEditMessage');
    if (!element) return;
    element.textContent = '';
    element.classList.add('hidden');
  }
})();
