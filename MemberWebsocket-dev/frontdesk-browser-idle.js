(() => {
  'use strict';
  const idleMs = 30 * 60 * 1000;
  const keyPattern = /^[a-f0-9]{64}$/;
  function create({ liffId, now = () => Date.now(), storage = window.sessionStorage } = {}) {
    const channel = /^([0-9]{5,30})-[A-Za-z0-9_-]+$/.exec(liffId || '')?.[1];
    if (!channel) throw new Error('LINE 登入入口設定不正確。');
    const storageKey = 'frontdesk-idle-v1:' + channel;
    let current = null;
    let pendingBegin = false;
    const read = () => {
      try { return JSON.parse(storage.getItem(storageKey) || 'null'); }
      catch { return null; }
    };
    const save = record => {
      try { storage.setItem(storageKey, JSON.stringify(record)); return true; }
      catch { return false; }
    };
    const remaining = record => {
      const ts = now();
      if (!keyPattern.test(record?.key || '') || !Number.isFinite(record?.activityAt) || ts < record.activityAt) return 0;
      return Math.max(0, record.activityAt + idleMs - ts);
    };
    return Object.freeze({
      restore() {
        pendingBegin = false;
        current = read();
        if (!current) return 'missing';
        if (!remaining(current)) { current = null; save({ expired: true }); return 'expired'; }
        return 'ready';
      },
      begin() {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        current = { key: Array.from(bytes, v => v.toString(16).padStart(2, '0')).join(''), activityAt: now() };
        pendingBegin = true;
      },
      payload({ interactive = false } = {}) {
        if (!current || !remaining(current)) return null;
        return { key: current.key, operation: pendingBegin ? 'begin' : interactive ? 'touch' : 'check' };
      },
      acknowledge(operation) {
        if (!current || operation === 'check' || (operation === 'begin' && !pendingBegin)) return;
        if (operation === 'touch' && (pendingBegin || read()?.key !== current.key)) return;
        if (operation === 'touch') current = { key: current.key, activityAt: now() };
        pendingBegin = false;
        save(current);
      },
      invalidate() {
        const stored = read();
        if (!stored || stored.key === current?.key) save({ expired: true });
        current = null;
        pendingBegin = false;
      },
      remainingMs() { return remaining(current); },
    });
  }
  window.FrontdeskBrowserIdle = Object.freeze({ create, idleMs });
})();
