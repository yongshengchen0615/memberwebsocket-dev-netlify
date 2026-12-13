(() => {
  'use strict';
  const enabled = new URL(location.href).searchParams.get('platformWorkbench') === '1';
  const marker = 'platform-native-settings';
  const invalid = () => Object.assign(new Error('工作台登入已失效，請從總管理端重新開啟。'), {
    status: 401, code: 'WORKBENCH_SESSION_INVALID',
  });
  const reads = new Set(['admin.bootstrap', 'admin.members.list', 'admin.member-records.list', 'admin.terms.list', 'admin.pointcards.list', 'admin.event-tickets.list', 'admin.calendar-items.list', 'admin.fixed-tickets.list', 'admin.booking.manage.bootstrap', 'admin.booking.resources.bootstrap', 'admin.booking.risk.get', 'admin.booking.pending-confirmations', 'admin.booking.price.catalog',
    'admin.booking.technician-leave.calendar', 'admin.booking.legacy-closures.list',
    'platform.technician.get', 'platform.technician.leave-policy.get', 'platform.technician.availability.get', 'platform.client-display.get', 'platform.native-line.get', 'admin.pointcard.settings.get', 'admin.event-ticket.settings.get', 'admin.ticket-visibility.get', 'admin.grant-message-presets.list', 'admin.member-event-tickets.catalog', 'admin.service-grants.catalog', 'admin.service-grants.preview']);
  let current = null;
  let config = null;

  async function post(action, payload, scope, key) {
    const endpoint = new URL(config.supabaseFunctionUrl);
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/i.test(config.supabaseUrl || '') ||
        endpoint.origin !== config.supabaseUrl || !/^\/functions\/v1\/api\/?$/.test(endpoint.pathname) ||
        endpoint.search || endpoint.hash || endpoint.username || endpoint.password || !config.supabasePublishableKey) {
      throw Object.assign(new Error('商家 API 設定不正確。'), { code: 'CONFIG_ERROR' });
    }
    endpoint.pathname = '/functions/v1/platform-api';
    let response, result;
    try {
      response = await fetch(endpoint.href, {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json', apikey: config.supabasePublishableKey },
        body: JSON.stringify({ ...payload, action, business: scope.business, surface: scope.surface,
          ...(key ? { workbenchSession: key } : {}) }),
      });
      result = await response.json();
    } catch {
      const code = reads.has(action) ? 'NETWORK_ERROR' : 'API_RESPONSE_UNCERTAIN';
      throw Object.assign(new Error('無法確認伺服器結果，請重新整理確認。'), { code });
    }
    if (!response.ok || result?.ok !== true) {
      const error = Object.assign(new Error(result?.error?.message || '商家設定操作未完成。'), {
        status: response.status, code: result?.error?.code,
      });
      if (current && (response.status === 401 ||
          ['PLATFORM_ADMIN_REQUIRED', 'BUSINESS_FORBIDDEN'].includes(error.code))) {
        clear();
        window.dispatchEvent(new CustomEvent('native-admin:access-ended', { detail: error }));
      }
      throw error;
    }
    return result.data;
  }

  function clear() {
    current = null;
    config = null;
    window.NativeMerchantWorkbench.discard();
  }

  async function start(publicConfig) {
    const selected = window.NativeMerchantWorkbench.selected();
    if (!enabled || selected?.surface !== 'admin' || publicConfig.business !== selected.business) throw invalid();
    config = publicConfig;
    current = await window.NativeMerchantWorkbench.enter((action, payload) => post(action, payload, selected, null));
    return { config, idToken: marker };
  }

  function getSession() {
    return current && config ? { config, idToken: marker } : null;
  }

  async function request(action, payload) {
    if (!current || !config || Date.parse(current.sessionExpiresAt) <= Date.now()) {
      const error = invalid();
      clear();
      window.dispatchEvent(new CustomEvent('native-admin:access-ended', { detail: error }));
      throw error;
    }
    const session = current;
    const nativePayload = { ...payload };
    delete nativePayload.idToken;
    delete nativePayload.workbenchSession;
    if (!nativePayload.requestId && ['admin.member.update', 'admin.member.force-logout', 'admin.terms.draft.save', 'admin.terms.activate', 'admin.pointcards.save', 'admin.tickets.save', 'admin.event-tickets.save', 'admin.calendar-items.save', 'admin.fixed-tickets.save', 'admin.booking.messages.save', 'admin.booking.type.create', 'admin.booking.type.update', 'admin.booking.type.delete',
      'admin.booking.type.reorder', 'admin.booking.service.save', 'admin.booking.service.delete', 'admin.booking.services.batch', 'admin.booking.resources.technician.save', 'admin.grant-message-presets.save'].includes(action)) {
      nativePayload.requestId = crypto.randomUUID();
    }
    const result = await post(action, nativePayload, session, session.session);
    if (current !== session) throw invalid();
    if (action === 'admin.bootstrap' && (result?.authorization !== 'platform-root' || result?.business?.slug !== session.business)) {
      clear();
      throw invalid();
    }
    return result;
  }

  if (enabled) window.NativeAdminWorkbench = Object.freeze({ start, getSession, request, clear });
})();
