(() => {
  'use strict';
  // A LIFF has one Endpoint URL. A notification callback may therefore land
  // on the admin document used by that LIFF. Select one purpose BEFORE either
  // management login starts; never initialize two LIFF owners on one visit.
  const source = new URL('./notification-recipient-link.html', document.currentScript.src);
  const query = new URLSearchParams(location.search);
  const raw = query.get('liff.state') || '';
  const offset = raw.indexOf('?');
  const nested = new URLSearchParams(offset >= 0 ? raw.slice(offset + 1) : raw.replace(/^\/?/, ''));
  const requested = query.has('challenge') || nested.has('challenge');
  let mounted = false;

  async function mount() {
    if (mounted) return;
    mounted = true;
    const loading = document.createElement('main');
    loading.className = 'panel';
    loading.dataset.notificationProof = 'true';
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = '正在開啟管理員通知收件者驗證…';
    loading.append(message);
    for (const child of document.body.children) if (child.tagName !== 'SCRIPT') child.hidden = true;
    document.body.append(loading);
    document.title = '商家管理員通知收件者驗證';
    try {
      const response = await fetch(source.href, {cache:'no-store', signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error('無法載入通知驗證頁面，請重新整理。');
      const parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
      const panel = parsed.querySelector('main.panel');
      if (!panel?.querySelector('#recipientLinkStatus') || !panel.querySelector('#retryRecipientLink')
        || !panel.querySelector('#closeRecipientLink')) throw new Error('通知驗證頁面版本不相容，請重新整理。');
      // Import only the known same-origin proof view, never its SDK scripts.
      // Keep URL, liff.state and OAuth parameters intact for the existing proof
      // script to initialize the notification LIFF at its original Endpoint.
      for (const style of parsed.querySelectorAll('head style')) document.head.append(document.importNode(style, true));
      const view = document.importNode(panel, true);
      view.dataset.notificationProof = 'true';
      loading.replaceWith(view);
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL('./notification-recipient-link.js?v=20261203-entry-1', source).href;
        script.onload = resolve;
        script.onerror = () => reject(new Error('通知驗證元件載入失敗，請重新整理。'));
        document.head.append(script);
      });
    } catch (error) {
      const view = document.querySelector('[data-notification-proof]') || loading;
      const status = document.createElement('p');
      status.setAttribute('role', 'alert');
      status.textContent = error.message;
      const retry = document.createElement('button');
      retry.type = 'button';retry.textContent = '重新載入通知驗證';
      retry.addEventListener('click', () => location.reload());
      view.replaceChildren(status, retry);
    }
  }
  Object.defineProperty(window, 'MerchantNotificationEntry', {
    value:Object.freeze({mountIfRequested() {
      if (!requested) return false;
      void mount();
      return true;
    }}), configurable:false, writable:false
  });
})();
