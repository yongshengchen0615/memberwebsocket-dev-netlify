(() => {
  'use strict';
  const idleMs = 30 * 60 * 1000;
  const keyPattern = /^[a-f0-9]{64}$/;
  function create({ liffId, minutes=30, scope='', routed=false, now = () => Date.now(), storage = window.sessionStorage } = {}) {
    if(!Number.isSafeInteger(minutes)||minutes<1||minutes>2147483647)throw Error('閒置分鐘不正確。');
    let limit=minutes*60000;
    const channel = /^([0-9]{5,30})-[A-Za-z0-9_-]+$/.exec(liffId || '')?.[1];
    if (!channel) throw new Error('LINE 登入入口設定不正確。');
    const storageKey = 'frontdesk-idle-v1:' + channel+(scope?':'+encodeURIComponent(scope):'');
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
      return Math.max(0, Math.min(record.activityAt + limit,Number.isFinite(record.deadlineAt)?record.deadlineAt:Infinity) - ts);
    };
    return Object.freeze({
      restore() {
        pendingBegin = false;
        current = read();
        if(routed&&Number.isSafeInteger(current?.minutes)&&current.minutes>0)limit=current.minutes*60000;
        if (!current) return 'missing';
        if (!remaining(current)) { current = null; save({ expired: true }); return 'expired'; }
        return 'ready';
      },
      begin() {
        // A fresh key cannot inherit the preceding routed session's cap.
        limit=minutes*60000;
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        current = { key: Array.from(bytes, v => v.toString(16).padStart(2, '0')).join(''), activityAt: now() };
        pendingBegin = true;
      },
      payload({ interactive = false,select=false } = {}) {
        if (!current || !remaining(current)) return null;
        return { key: current.key, operation: pendingBegin ? 'begin' : select ? 'select' : interactive ? 'touch' : 'check' };
      },
      acknowledge(operation,policy,startedAt=now()) {
        if (!current || !remaining(current) || (operation === 'begin' && !pendingBegin)) return;
        if (operation !== 'begin' && (pendingBegin || read()?.key !== current.key)) return;
        const dynamic=routed&&Number.isSafeInteger(policy?.minutes)&&policy.minutes>0&&Number.isFinite(policy.remainingMs)&&policy.remainingMs>=0;
        const oldDeadline=now()+remaining(current);
        if (operation === 'touch') current = { key: current.key, activityAt: now() };
        if(dynamic){
          limit=policy.minutes*60000;
          current={...current,minutes:policy.minutes,deadlineAt:Math.min(operation==='begin'||operation==='touch'?Infinity:oldDeadline,startedAt+policy.remainingMs)};
        }else if(operation==='check'||operation==='select')return;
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
