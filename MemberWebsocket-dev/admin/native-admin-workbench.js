(() => {
  'use strict';
  const enabled = new URL(location.href).searchParams.get('platformWorkbench') === '1';
  const marker = 'platform-native-settings';
  const invalid = () => Object.assign(new Error('工作台登入已失效，請從總管理端重新開啟。'), {
    status: 401, code: 'WORKBENCH_SESSION_INVALID',
  });
  const reads = new Set(['admin.bootstrap', 'admin.sync.status', 'admin.members.list', 'admin.members.presence.list', 'admin.member-records.list', 'admin.terms.list', 'admin.member-join-technicians.get', 'admin.membership-rewards.get', 'admin.pointcards.list', 'admin.event-tickets.list', 'admin.calendar-items.list', 'admin.fixed-tickets.list', 'admin.booking.manage.bootstrap', 'admin.booking.resources.bootstrap', 'admin.booking.risk.get', 'admin.booking.pending-confirmations', 'admin.booking.participants.edit-list', 'admin.booking.calendar.day-copy', 'admin.booking.cancellation.queue', 'admin.booking.cancellation.records', 'admin.booking.status.records', 'admin.booking.relay.sent-rooms', 'admin.booking.record.detail', 'admin.booking.participants.technicians.list', 'admin.booking.participants.items.list', 'admin.booking.price.catalog', 'admin.booking.phone.slots', 'admin.booking.proxy.members', 'admin.booking.proxy.slots', 'admin.booking.status.complete.preview',
    'admin.booking.completed.preview', 'admin.booking.benefits.list', 'admin.booking.receipt.list', 'admin.booking.receipt.url', 'admin.booking.receipt.options',
    'admin.booking.technician-leave.calendar', 'admin.booking.legacy-closures.list', 'admin.booking.member-technicians.get',
    'platform.technician.get', 'platform.technician.leave-policy.get', 'platform.technician.availability.get', 'platform.client-display.get', 'platform.native-line.get', 'admin.pointcard.settings.get', 'admin.event-ticket.settings.get', 'admin.ticket-visibility.get', 'admin.grant-message-presets.list', 'admin.member-grants.notice-presets', 'admin.member-event-tickets.catalog', 'admin.service-grants.catalog', 'admin.service-grants.preview']);
  let current = null;
  let expiryTimer = null;
  let config = null;

  const uncertain = () => Object.assign(new Error('無法確認操作結果，請重新整理確認。'), {
    code: 'API_RESPONSE_UNCERTAIN',
  });
  const requiresConfirmation = action =>
    action === 'admin.member-join-technicians.save' || action === 'admin.membership-rewards.save' ||
    action === 'admin.booking.receipt.register' || action === 'admin.booking.receipt.dismiss' ||
    action === 'admin.member-event-tickets.issue' || action === 'admin.member-grants.add' || action === 'admin.service-grants.add' || action === 'admin.booking.proxy.create' || action === 'admin.booking.phone.create' || action === 'admin.booking.status.update' || action === 'admin.booking.status.complete' || action === 'admin.booking.status.no-show' || action === 'admin.booking.status.no-show-restore' || action === 'admin.booking.status.cancel' || action === 'admin.booking.completed.correct' || action === 'admin.booking.benefits.update' || action === 'admin.booking.cancellation.review' || action === 'admin.booking.participants.technicians.update' || action === 'admin.booking.participants.items.update';

  async function post(action, payload, scope, key) {
    const endpoint = new URL(config.supabaseFunctionUrl);
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/i.test(config.supabaseUrl || '') ||
        endpoint.origin !== config.supabaseUrl || !/^\/functions\/v1\/api\/?$/.test(endpoint.pathname) ||
        endpoint.search || endpoint.hash || endpoint.username || endpoint.password || !config.supabasePublishableKey) {
      throw Object.assign(new Error('商家服務入口設定不正確，請聯絡總管理員。'), { code: 'CONFIG_ERROR' });
    }
    endpoint.pathname = '/functions/v1/platform-api';
    let response, result;
    try {
      response = await fetch(endpoint.href, {
        method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json', apikey: config.supabasePublishableKey },
        body: JSON.stringify({ ...payload, action, business: scope.business, surface: scope.surface,
          ...(key ? { workbenchSession: key } : {}) }),
      });
      // A gateway can return an HTML denial. Preserve its status so protected
      // rows are still cleared when the response is not JSON.
      result = await response.json().catch(error => {
        if (response.status === 401 || response.status === 403) return null;
        throw error;
      });
    } catch {
      if (!reads.has(action)) throw uncertain();
      throw Object.assign(new Error('無法確認操作結果，請重新整理確認。'), {code: 'NETWORK_ERROR'});
    }
    // A proxy or the database gateway can fail after the transaction committed.
    // Only a well-formed business rejection can settle a pending issuance.
    if (requiresConfirmation(action) && response.status !== 401 && response.status !== 403) {
      const rejected = result?.ok === false && typeof result.error?.code === 'string' && result.error.code.length > 0;
      const accepted = response.ok && result?.ok === true && result.error == null;
      if (response.status >= 500 || response.status === 408 || (!accepted && !rejected)) throw uncertain();
    }
    if (!response.ok || result?.ok !== true) {
      const error = Object.assign(new Error(result?.error?.message || '商家設定操作未完成。'), {
        status: response.status, code: result?.error?.code,
      });
      if (current === scope && (response.status === 401 ||
          ['PLATFORM_ADMIN_REQUIRED', 'BUSINESS_FORBIDDEN'].includes(error.code))) {
        endAccess(error);
      }
      throw error;
    }
    return result.data;
  }

  function cancelExpiry() {
    if (expiryTimer !== null) window.clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  function scheduleExpiry(session) {
    cancelExpiry();
    if (!validSession(session)) return endAccess(invalid());
    const remaining = Date.parse(session.sessionExpiresAt) - Date.now();
    // timer-policy: deadline; reason=clear private views at the server session expiry even when idle; cleanup=clear, replacement or pagehide; test=native_admin_workbench_transport.test.js
    expiryTimer = window.setTimeout(() => {
      if (current !== session) return;
      if (validSession(session)) scheduleExpiry(session);
      else endAccess(invalid());
    }, Math.min(remaining, 2147483647));
  }

  function clear() {
    cancelExpiry();
    current = null;
    config = null;
    window.NativeMerchantWorkbench.discard();
  }

  function endAccess(error) {
    clear();
    window.dispatchEvent(new CustomEvent('native-admin:access-ended', { detail: error }));
    return error;
  }

  async function start(publicConfig) {
    const selected = window.NativeMerchantWorkbench.selected();
    if (!enabled || selected?.surface !== 'admin' || publicConfig.business !== selected.business) throw invalid();
    cancelExpiry();
    current = null;
    config = publicConfig;
    current = await window.NativeMerchantWorkbench.enter((action, payload) => post(action, payload, selected, null));
    if (!validSession(current)) throw endAccess(invalid());
    scheduleExpiry(current);
    return { config, idToken: marker };
  }

  function getSession() {
    return validSession(current) ? { config, idToken: marker } : null;
  }

  function validSession(session) {
    return session && config && session.business === config.business &&
      (!window.BusinessContext || session.business === window.BusinessContext.slug) &&
      Date.parse(session.sessionExpiresAt) > Date.now();
  }

  async function request(action, payload) {
    if (!validSession(current)) throw endAccess(invalid());
    const session = current;
    const generation = window.BusinessContext?.generation;
    const nativePayload = { ...payload };
    delete nativePayload.idToken;
    delete nativePayload.workbenchSession;
    if (!nativePayload.requestId && ['admin.member.update', 'admin.member.force-logout', 'admin.terms.draft.save', 'admin.terms.activate', 'admin.pointcards.save', 'admin.tickets.save', 'admin.event-tickets.save', 'admin.calendar-items.save', 'admin.fixed-tickets.save', 'admin.booking.messages.save', 'admin.booking.type.create', 'admin.booking.type.update', 'admin.booking.type.delete',
      'admin.booking.type.reorder', 'admin.booking.service.save', 'admin.booking.service.delete', 'admin.booking.services.batch', 'admin.booking.resources.technician.save', 'admin.grant-message-presets.save'].includes(action)) {
      nativePayload.requestId = crypto.randomUUID();
    }
    const stillValid = () => generation === window.BusinessContext?.generation && validSession(session);
    let result;
    try {
      result = await post(action, nativePayload, session, session.session);
    } catch (error) {
      // Expiry also applies if the last read timed out or the gateway failed.
      // A previous session must never sign out its replacement.
      if (current === session && !stillValid()) {
        endAccess(invalid());
        throw requiresConfirmation(action) ? uncertain() : invalid();
      }
      throw error;
    }
    if (current !== session || !stillValid()) {
      if (current === session) endAccess(invalid());
      throw requiresConfirmation(action) ? uncertain() : invalid();
    }
    if (action === 'admin.bootstrap' && (result?.authorization !== 'platform-root' || result?.business?.slug !== session.business)) {
      throw endAccess(invalid());
    }
    return result;
  }

  if (enabled) {
    window.addEventListener('pagehide', cancelExpiry);
    window.addEventListener('pageshow', event => {
      if (event.persisted && current) scheduleExpiry(current);
    });
    window.NativeAdminWorkbench = Object.freeze({ start, getSession, request, clear,
      isPreparingFeatures: () => validSession(current) && current.prepareFeatures===true,
      isPreparingTechnicianSchedule: () => validSession(current) && current.prepareTechnicians===true });
  }
})();
