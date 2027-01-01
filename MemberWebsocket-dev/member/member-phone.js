(() => {
  'use strict';

  const COUNTRY_CODES = Object.freeze([
    ['+886', '台灣 +886'],
    ['+86', '中國 +86'],
    ['+852', '香港 +852'],
    ['+853', '澳門 +853'],
    ['+81', '日本 +81'],
    ['+82', '韓國 +82'],
    ['+65', '新加坡 +65'],
    ['+60', '馬來西亞 +60'],
    ['+66', '泰國 +66'],
    ['+84', '越南 +84'],
    ['+63', '菲律賓 +63'],
    ['+62', '印尼 +62'],
    ['+1', '美國／加拿大 +1'],
    ['+44', '英國 +44'],
    ['+61', '澳洲 +61'],
    ['+64', '紐西蘭 +64'],
    ['+91', '印度 +91'],
    ['+971', '阿聯酋 +971'],
    ['+33', '法國 +33'],
    ['+49', '德國 +49'],
  ]);

  const TRUNK_ZERO_CODES = new Set(['+886', '+81', '+82', '+60', '+66', '+84', '+63', '+62', '+44', '+61', '+64', '+33', '+49']);
  const SUPPORTED_CODES = COUNTRY_CODES.map(([code]) => code).sort((a, b) => b.length - a.length);

  function compact(value) {
    return String(value || '').trim().replace(/[()\s.\-]/g, '');
  }

  function isValidE164(value) {
    return /^\+[1-9]\d{7,14}$/.test(String(value || ''));
  }

  function hasSuspiciousRepetition(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return /(\d)\1{6,}/.test(digits);
  }

  function isValidPhone(value) {
    const phone = String(value || '');
    if (!isValidE164(phone) || hasSuspiciousRepetition(phone)) return false;
    if (phone.startsWith('+886')) {
      return /^\+886(?:9\d{8}|[2-8]\d{7,8})$/.test(phone);
    }
    return true;
  }

  function normalizeStored(value) {
    const phone = compact(value);
    if (isValidPhone(phone)) return phone;
    if (/^0\d{8,9}$/.test(phone)) return `+886${phone.slice(1)}`;
    return '';
  }

  function compose(countryCode, localNumber) {
    const code = String(countryCode || '').trim();
    if (!/^\+[1-9]\d{0,2}$/.test(code)) return '';
    let local = compact(localNumber);
    if (local.startsWith('+')) return isValidPhone(local) ? local : '';
    if (!/^\d{5,14}$/.test(local)) return '';
    if (TRUNK_ZERO_CODES.has(code) && local.startsWith('0')) local = local.slice(1);
    const phone = `${code}${local}`;
    return isValidPhone(phone) ? phone : '';
  }

  function split(value, fallbackCountryCode = '+886') {
    const raw = compact(value);
    if (/^0\d{8,9}$/.test(raw)) return { countryCode: '+886', localNumber: raw };
    const normalized = normalizeStored(raw);
    if (!normalized) return { countryCode: fallbackCountryCode, localNumber: raw };
    const countryCode = SUPPORTED_CODES.find((code) => normalized.startsWith(code)) || fallbackCountryCode;
    let localNumber = normalized.slice(countryCode.length);
    if (TRUNK_ZERO_CODES.has(countryCode) && localNumber) localNumber = `0${localNumber}`;
    return { countryCode, localNumber };
  }

  // Keep an older international number intact when its prefix is absent from the menu.
  function splitForSelect(value, select) {
    const stored = normalizeStored(value);
    if (stored && select && !Array.from(select.options).some(o => o.value && stored.startsWith(o.value))) {
      return { countryCode: '', localNumber: stored };
    }
    return split(value);
  }

  // A phone remains a valid stored contact even when its region cannot
  // receive a new verification SMS. Keep the seller's current policy visible.
  const SMS_MOBILE_FORMATS = {
    '+886': /^\+8869\d{8}$/,
    '+86': /^\+861[3-9]\d{9}$/,
    '+852': /^\+852[4-9]\d{7}$/,
    '+853': /^\+8536\d{7}$/,
    '+65': /^\+65[89]\d{7}$/,
    '+60': /^\+60(?:11\d{8}|159\d{7}|1[02346789]\d{7})$/,
  };
  function smsValidationMessage(phone, allowed) {
    if (!isValidPhone(phone)) return '請輸入正確且可接收簡訊的手機號碼。';
    const code = SUPPORTED_CODES.find(value => phone.startsWith(value));
    if (Array.isArray(allowed) && (!code || !allowed.includes(code))) return '此地區尚未開放手機簡訊驗證。';
    const format = SMS_MOBILE_FORMATS[code];
    return format && !format.test(phone) ? '請輸入此地區正確且可接收簡訊的手機號碼。' : '';
  }
  function markSmsRegions(select, required, allowed) {
    if (!select) return;
    const labels = new Map(COUNTRY_CODES);
    const restricted = required === true && Array.isArray(allowed);
    for (const option of Array.from(select.options || [])) {
      const label = labels.get(option.value);
      if (label) option.textContent = restricted && !allowed.includes(option.value) ? label + '（未開放簡訊）' : label;
    }
  }

  // UX-only countdown. The atomic public DB reservation is authoritative.
  let cooldownUntil = 0;
  const buttonTimers = new Map();
  function rememberSmsCooldown(seconds) {
    const value = Number(seconds);
    if (Number.isInteger(value) && value > 0 && value <= 86400) {
      cooldownUntil = Math.max(cooldownUntil, Date.now() + value * 1000);
    }
  }
  function smsCooldownRemaining() {
    return Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
  }
  // A native tutorial temporarily owns the same button. Stop only its UI
  // timer. The actual deadline remains shared and continues to elapse.
  function pauseSmsCountdown(button) {
    const oldTimer = buttonTimers.get(button);
    if (oldTimer !== undefined) window.clearTimeout(oldTimer);
    buttonTimers.delete(button);
  }
  function renderSmsCooldownButton(button, normalLabel = '重新發送驗證碼') {
    if (!button) return;
    pauseSmsCountdown(button);
    const left = smsCooldownRemaining();
    button.disabled = left > 0;
    button.textContent = left > 0
      ? `重新發送（${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}）`
      : normalLabel;
    if (left > 0) {
      // timer-policy: deadline; reason=render remaining server-authorized SMS cooldown; cleanup=pagehide/expiry; test=tests/phone_sms_cooldown_ui.test.js
      const timer = window.setTimeout(() => renderSmsCooldownButton(button, normalLabel), 1000);
      buttonTimers.set(button, timer);
    }
  }
  window.addEventListener?.('pagehide', () => {
    for (const timer of buttonTimers.values()) window.clearTimeout(timer);
    buttonTimers.clear();
  });

  window.MemberPhone = Object.freeze({
    COUNTRY_CODES, compose, split, splitForSelect, normalizeStored, isValidE164, isValidPhone, smsValidationMessage, markSmsRegions,
    rememberSmsCooldown, smsCooldownRemaining, renderSmsCooldownButton, pauseSmsCountdown,
  });
})();
