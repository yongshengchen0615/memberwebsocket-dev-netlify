(() => {
  'use strict';

  const SUPABASE_URL_PATTERN = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i;
  const SUPABASE_FUNCTION_PATTERN = /^https:\/\/[a-z0-9-]+\.supabase\.co\/functions\/v1\/[A-Za-z0-9_-]+$/i;
  const FRESH_LOGIN_QUERY = 'member_system_reauth';
  const FRESH_LOGIN_MAX_AGE_MS = 5 * 60 * 1000;
  const READ_RETRY_DELAY_MS = 400;
  const READ_TIMEOUT_MS = 12000;
  const BOOTSTRAP_TIMEOUT_MS = 30000;
  const WRITE_TIMEOUT_MS = 30000;
  const pendingReads = new Map();
  const sessions = new Map();
  const sessionDataDeadlines = new WeakMap();
  const realtimeSubscriptions = new Map();
  const realtimeStatuses = new Map();
  let realtimeSdkPending = null;
  let realtimeClient = null;
  let realtimeClientKey = '';
  let realtimeChannelSequence = 0;
  const realtimeChannelRemovals = new WeakMap();
  let presenceContext = null;
  let presenceHooksBound = false;
  let presenceHeartbeatTimer = null;
  let isTerminatingAccess = false;
  let idlePage = null;
  let idleLocked = false;
  const PRESENCE_HEARTBEAT_MS = 30_000;
  const PRESENCE_RESUME_SIGNAL_MS = 60_000;

  const PRESENCE_BY_SURFACE = Object.freeze({
    member: Object.freeze({ clientType: 'member', prefix: 'user.member.presence' }),
    points: Object.freeze({ clientType: 'points', prefix: 'user.pointcard.presence' }),
    event: Object.freeze({ clientType: 'event', prefix: 'user.event.presence' }),
    calendar: Object.freeze({ clientType: 'calendar', prefix: 'user.calendar.presence' }),
    booking: Object.freeze({ clientType: 'booking', prefix: 'user.booking.presence' })
  });

  // Only known reads may be retried or shared. A newly added mutation must
  // never inherit read semantics just because it is absent from a write list.
  const READ_ACTIONS = new Set([
    'user.member.bootstrap', 'user.member.monthly-tier-benefits', 'user.member.oa.check',
    'user.pointcard.bootstrap', 'user.pointcard.detail', 'user.pointcard.booking-selections.detail',
    'user.event.bootstrap', 'user.event.ticket.detail', 'user.event.booking-selections.detail', 'user.event.member-activities',
    'user.calendar.bootstrap', 'user.calendar.date.details', 'user.booking.benefits',
    'admin.bootstrap', 'admin.terms.list', 'admin.platinum.get', 'admin.membership-rewards.get', 'admin.members.list', 'admin.members.presence.list',
    'admin.member-records.list', 'admin.pointcards.list', 'admin.event-tickets.list',
    'admin.calendar-items.list', 'admin.summary', 'admin.integration-overview',
    'admin.ticket-visibility.get', 'admin.service-grants.catalog', 'admin.service-grants.preview',
    'admin.booking.receipt.list', 'admin.booking.receipt.options', 'admin.booking.member-technicians.get',
    'member.friend.list', 'member.received-bookings.list', 'member.invitation.summary', 'event.today-usable',
    'points.transfer.options', 'points.transfer.receiver',
  ]);

  function clientError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  // The legacy business API is a single-merchant data plane. A tenant URL must
  // never silently fall through to another merchant's existing membership data.
  function assertLegacyTenantScope() {
    const search = String(window.location?.search || '').replace(/^\?/, '');
    const isTenantScoped = search.split('&').some(segment => {
      if (!segment) return false;
      try { return decodeURIComponent(segment.split('=')[0].replace(/\+/g, ' ')).toLowerCase() === 'tenant'; }
      catch { return true; } // Malformed query keys fail closed.
    });
    if (isTenantScoped) {
      throw clientError('TENANT_NOT_READY', '此商家的會員資料環境尚未獨立開通，請由商家專用入口登入。');
    }
  }

  async function loadConfig() {
    assertLegacyTenantScope();
    let lastError;
    let config = window.BusinessContext?.readEmbeddedConfig?.();
    for (let attempt = 0; !config && attempt < 2; attempt += 1) {
      try {
        // Same-origin absolute path is stable for LIFF callback URLs and /admin/ routes.
        const result = await fetchWithTimeout('/config/config.json', { cache: 'no-store' }, READ_TIMEOUT_MS, (response) => response.text());
        if (!result.response.ok) throw clientError('CONFIG_ERROR', '讀取 config.json 失敗。');
        config = JSON.parse(result.body);
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw clientError('CONFIG_ERROR', 'config.json 格式不正確。');
        break;
      } catch (error) {
        config = null;
        lastError = error && error.code === 'CONFIG_ERROR' ? error : clientError('CONFIG_ERROR', '無法讀取公開設定，請確認網路後重試。');
        if (attempt === 0) await wait(READ_RETRY_DELAY_MS);
      }
    }
    if (!config) throw lastError || clientError('CONFIG_ERROR', '無法讀取公開設定。');
    // Business discovery is separate from the public config request. Preserve
    // BUSINESS_NOT_FOUND / authorization errors instead of misreporting network failure.
    if (window.BusinessContext) await window.BusinessContext.configure(config);
    return config;
  }

  function validateConfig(config, surface) {
    const keys = { member: 'memberLiffId', points: 'pointsLiffId', admin: 'adminLiffId', event: 'eventLiffId', calendar: 'calendarLiffId', booking: 'bookingLiffId' };
    const key = keys[surface];
    const liffId = String(config && config[key] || '').trim();
    const supabaseUrl = String(config && config.supabaseUrl || '').trim();
    const functionUrl = String(config && config.supabaseFunctionUrl || '').trim();
    const publishableKey = String(config && config.supabasePublishableKey || '').trim();

    if (!SUPABASE_URL_PATTERN.test(supabaseUrl) || supabaseUrl.includes('REPLACE_')) {
      throw clientError('CONFIG_ERROR', '平台連線網址尚未設定，請聯絡總管理員。');
    }
    if (!SUPABASE_FUNCTION_PATTERN.test(functionUrl) || functionUrl.includes('REPLACE_')) {
      throw clientError('CONFIG_ERROR', '功能服務入口尚未設定，請聯絡總管理員。');
    }
    // Both formats above exclude credentials, ports, query strings and paths
    // outside the function prefix; DNS host names remain case-insensitive.
    if (!functionUrl.toLowerCase().startsWith(supabaseUrl.toLowerCase() + '/functions/v1/')) {
      throw clientError('CONFIG_ERROR', '功能服務入口與平台設定不一致，請聯絡總管理員。');
    }
    if (!publishableKey || publishableKey.includes('REPLACE_')) {
      throw clientError('CONFIG_ERROR', '平台連線設定尚未完成，請聯絡總管理員。');
    }
    // Realtime is optional for initial authentication and API access. If the
    // SDK fails to load, subscribeRealtime uses authenticated periodic reads.
    if (!key || !liffId || liffId.includes('REPLACE_WITH_')) {
      const label = surface === 'admin' ? 'Admin' : surface === 'points' ? 'Points' : surface === 'event' ? 'Event' : surface === 'calendar' ? 'Calendar' : surface === 'booking' ? 'Booking' : 'Member';
      throw clientError('CONFIG_ERROR', `尚未設定 ${label} LIFF ID。` + (surface === 'admin' ? '' : '請使用商家專屬入口，並請管理員在商家的 LINE 設定完成此功能入口。'));
    }
    const ids = Object.values(keys).map((name) => String(config && config[name] || '').trim()).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw clientError('CONFIG_ERROR', '會員、集點卡、票卷、日曆、預約與管理端必須使用不同的 LIFF ID。');
  }

  async function signIn(config, surface, { deferPresence = false } = {}) {
    let attempt;
    const idleAdmin=surface==='admin'&&config.business&&Number.isSafeInteger(config.portalIdleMinutes)&&config.portalIdleMinutes>0&&!window.NativeAdminWorkbench;
    if ((surface !== 'admin'||idleAdmin) && window.MemberSurfaceIdle) {
      idlePage ??= window.MemberSurfaceIdle.createPage(idleAdmin?{...config,portalIdleRole:'admin'}:config, () => terminateAccessSession(idleAdmin?'ADMIN_IDLE_EXPIRED':'MEMBER_IDLE_EXPIRED'),portalIdle=>{
        const current=sessions.get(surface);if(!current)return;
        return sendRequest(current.config,surface,current.idToken,surface==='admin'?'admin.session.status':'user.'+surface+'.session.status',{portalIdle});
      });
      attempt = await idlePage.prepare();
    }
    try {
      const idToken = await lineSignIn(config, surface);
      if (surface === 'member') window.performance?.mark?.('member-startup:liff-ready');
      // Admin sessions are verified per request using the admin LINE channel
      // and server-side role; member single-device claims apply only to users.
      if (idToken && surface !== 'admin') {
        const claim=a=>claimBrowserSession(config,surface,idToken,a);
        if(attempt&&idlePage?.claim)await idlePage.claim(attempt,claim);else await claim(attempt);
        if (surface === 'member') window.performance?.mark?.('member-startup:session-claimed');
      }
      if(idleAdmin){
        const claim=a=>sendRequest(config,surface,idToken,'admin.session.claim',{portalIdle:idlePage?.marker('begin',a)});
        if(attempt&&idlePage?.claim)await idlePage.claim(attempt,claim);else await claim(attempt);
      }
      if (attempt && !idlePage.start(attempt)) throw idleExpiredError();
      sessions.set(surface, Object.freeze({ config, idToken: String(idToken || '') }));
      if (surface !== 'admin' && !deferPresence) await startPresence(config, surface, idToken);
      return idToken;
    } catch (error) {
      if(error?.code?.startsWith('PORTAL_IDLE_'))idlePage?.invalidate(attempt);
      if (attempt?.resume || error?.code === 'MEMBER_IDLE_EXPIRED'||error?.code?.startsWith('PORTAL_IDLE_')) idlePage?.lock();
      throw error;
    }
  }

  // Noncritical sign-in presence starts when the corresponding first view
  // is ready. Never open a record for a previous/revoked session.
  function startSurfacePresence(config, surface, idToken) {
    const current = sessions.get(surface);
    if (isTerminatingAccess || !PRESENCE_BY_SURFACE[surface] ||
      current?.config !== config || current?.idToken !== idToken) return;
    void startPresence(config, surface, idToken).then(() => {
      if (surface === 'member') window.performance?.mark?.('member-startup:presence-settled');
    }).catch(() => {});
  }

  function startMemberPresence(config, idToken) {
    startSurfacePresence(config, 'member', idToken);
  }

  const LOGIN_BROWSER_KEY = 'member-login-browser-v1' + (window.BusinessContext?.slug ? ':'+window.BusinessContext.slug : '');
  const LOGIN_REGISTERED_KEY = 'member-login-registered-v1' + (window.BusinessContext?.slug ? ':'+window.BusinessContext.slug : '');

  function browserLoginKey() {
    try {
      let key = window.localStorage.getItem(LOGIN_BROWSER_KEY);
      if (!key) {
        key = window.crypto.randomUUID() + window.crypto.randomUUID();
        window.localStorage.setItem(LOGIN_BROWSER_KEY, key);
      }
      if (!/^[a-f0-9-]{72}$/.test(key)) throw new Error('invalid browser key');
      return key;
    } catch (_) {
      throw clientError('AUTH_STORAGE_UNAVAILABLE', '無法安全保存登入連線，請允許本網站使用瀏覽器儲存空間。');
    }
  }

  async function claimBrowserSession(config, surface, idToken,attempt) {
    const browserKey = browserLoginKey();
    // Opening a LINE LIFF is a new authenticated login attempt, not a
    // background resume. The server atomically replaces older browser grants
    // only when the newly verified ID token was issued later.
    const mode = 'login';
    const action = surface === 'admin' ? 'admin.session.claim' : 'user.' + surface + '.session.claim';
    await sendRequest(config, surface, idToken, action, { browserKey, mode, portalIdle:idlePage?.marker('begin',attempt) });
    window.localStorage.setItem(LOGIN_REGISTERED_KEY, '1');
  }

  function getSession(surface) {
    if (surface === 'admin' && window.NativeAdminWorkbench) return window.NativeAdminWorkbench.getSession();
    if (surface !== 'admin' && !idleAllowsRequest()) return null;
    const session = sessions.get(surface);
    if (!session) return null;
    return { config: session.config, idToken: session.idToken };
  }

  async function initializeLine(liffId) {
    try {
      await withTimeout(window.liff.init({ liffId }), 8000, 'LINE 初始化逾時，請重新開啟此頁面。');
    } catch (error) {
      if (error?.code === 'REQUEST_TIMEOUT') throw error;
      throw clientError('LIFF_INIT_ERROR', 'LIFF 初始化失敗，請檢查 LINE 登入設定與網路連線。');
    }
  }

  async function lineSignIn(config, surface) {
    validateConfig(config, surface);
    if (!window.liff) throw clientError('LIFF_SDK_ERROR', 'LIFF SDK 載入失敗，請確認網路後重試。');
    const liffId = surface === 'admin' ? config.adminLiffId : surface === 'points' ? config.pointsLiffId : surface === 'event' ? config.eventLiffId : surface === 'calendar' ? config.calendarLiffId : surface === 'booking' ? config.bookingLiffId : config.memberLiffId;

    await initializeLine(liffId);

    const inLiffClient = typeof window.liff.isInClient === 'function' && window.liff.isInClient();
    if (inLiffClient) {
      if (!window.liff.isLoggedIn()) throw clientError('AUTH_REQUIRED', 'LINE LIFF 尚未完成登入，請重新開啟此 LIFF。');
    } else {
      const returned = consumeFreshLoginQuery(surface);
      if (!returned) {
        if (window.liff.isLoggedIn()) {
          try { window.liff.logout(); }
          catch (_) { throw clientError('AUTH_LOGOUT_FAILED', '無法清除先前的 LINE 登入，請重新開啟管理端。'); }
          if (window.liff.isLoggedIn()) throw clientError('AUTH_LOGOUT_FAILED', '先前的 LINE 登入尚未清除，請重新開啟管理端。');
        }
        redirectToFreshLogin(surface);
        await withTimeout(new Promise(() => {}), 8000, '登入跳轉未完成，請重新開啟此頁面。');
      }
      if (!window.liff.isLoggedIn()) {
        throw clientError('AUTH_REQUIRED', 'LINE 登入尚未完成，請重新整理後再登入。');
      }
    }

    const idToken = window.liff.getIDToken() || '';
    if (!idToken) throw clientError('AUTH_REQUIRED', '無法確認 LINE 登入身分，請重新開啟原入口；若仍無法登入，請聯絡店家或管理員。');
    return idToken;
  }

  function redirectToFreshLogin(surface) {
    const redirectUrl = new URL(window.location.href);
    // Correlate this tab's redirect only; this is not an authentication token.
    let nonce;
    try {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      nonce = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      window.sessionStorage.setItem(`${FRESH_LOGIN_QUERY}:${surface}`, JSON.stringify({
        nonce, createdAt: Date.now(), pathname: redirectUrl.pathname,
      }));
    } catch (_) {
      throw clientError('AUTH_STORAGE_UNAVAILABLE', '無法建立本次 LINE 登入流程，請允許此網站使用瀏覽器工作階段儲存後重試。');
    }
    redirectUrl.searchParams.set(FRESH_LOGIN_QUERY, `${surface}.${nonce}`);
    window.liff.login({ redirectUri: redirectUrl.toString() });
  }

  function consumeFreshLoginQuery(surface) {
    const current = new URL(window.location.href);
    const marker = current.searchParams.get(FRESH_LOGIN_QUERY);
    if (marker !== null) {
      current.searchParams.delete(FRESH_LOGIN_QUERY);
      window.history.replaceState({}, document.title, current.pathname + current.search + current.hash);
    }
    let pending;
    try {
      const key = `${FRESH_LOGIN_QUERY}:${surface}`;
      const raw = window.sessionStorage.getItem(key);
      // Consume before accepting, so reloading or replaying the URL requires login.
      window.sessionStorage.removeItem(key);
      pending = raw ? JSON.parse(raw) : null;
    } catch (_) { return false; }
    const age = Date.now() - Number(pending && pending.createdAt);
    return Boolean(pending && /^[a-f0-9]{32}$/.test(pending.nonce)
      && marker === `${surface}.${pending.nonce}` && pending.pathname === current.pathname
      && Number.isFinite(age) && age >= 0 && age <= FRESH_LOGIN_MAX_AGE_MS);
  }

  function createPresenceSessionId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') {
      throw clientError('PRESENCE_ID_UNAVAILABLE', '瀏覽器無法建立上下線紀錄識別。');
    }
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function currentPresenceIdToken(context) {
    // LINE may rotate the LIFF ID token during an existing browser session.
    // Only the token fingerprint claimed at login is granted server-side;
    // silently substituting a rotated token would falsely revoke this device.
    return String(context && context.idToken || '');
  }

  function clearPresenceHeartbeat() {
    if (presenceHeartbeatTimer !== null) {
      window.clearTimeout(presenceHeartbeatTimer);
      presenceHeartbeatTimer = null;
    }
  }

  function schedulePresenceHeartbeat() {
    clearPresenceHeartbeat();
    if (!presenceContext || presenceContext.closed) return;
    presenceHeartbeatTimer = window.setTimeout(() => {
      presenceHeartbeatTimer = null;
      void heartbeatPresence();
    }, PRESENCE_HEARTBEAT_MS);
  }

  async function heartbeatPresence() {
    const context = presenceContext;
    if (!context || context.closed) return;
    try {
      if (!context.onlineRecorded) {
        await startPresence(context.config, context.surface, currentPresenceIdToken(context), 'relogin');
        return;
      }
      await withTimeout(sendRequest(context.config, context.clientType, currentPresenceIdToken(context), context.prefix + '.heartbeat', {
        ...(context.config.business ? { business: context.config.business } : {}),
        sessionId: context.sessionId,
        reason: 'heartbeat'
      }), 1200, '上線狀態同步逾時。');
      context.lastSeenSignalAt = Date.now();
    } catch (error) {
      console.warn('presence heartbeat failed', error);
    } finally {
      schedulePresenceHeartbeat();
    }
  }

  function bindPresenceLifecycle() {
    if (presenceHooksBound) return;
    presenceHooksBound = true;
    window.addEventListener('pagehide', (event) => {
      clearPresenceHeartbeat();
      void stopPresence(event && event.persisted ? 'bfcache' : 'pagehide', true);
    });
    window.addEventListener('pageshow', (event) => {
      if (!event || !event.persisted || !presenceContext || !presenceContext.closed) return;
      const previous = presenceContext;
      presenceContext = null;
      void startPresence(previous.config, previous.surface, currentPresenceIdToken(previous), 'resume');
    });
    document.addEventListener('visibilitychange', () => {
      const context = presenceContext;
      if (!context) return;
      // LINE WebView may become hidden without firing pagehide when the LIFF page is closed.
      if (document.visibilityState !== 'visible') {
        void stopPresence('hidden', true);
        return;
      }
      // Use a fresh ID so a delayed offline beacon cannot close the resumed session.
      if (context.closed) {
        presenceContext = null;
        void startPresence(context.config, context.surface, currentPresenceIdToken(context), 'resume');
        return;
      }
      if (Date.now() - Number(context.lastSeenSignalAt || 0) >= PRESENCE_RESUME_SIGNAL_MS) {
        context.onlineRecorded = false;
        void startPresence(context.config, context.surface, currentPresenceIdToken(context), 'resume');
      } else {
        void heartbeatPresence();
      }
    });
  }

  async function startPresence(config, surface, idToken, reason = 'signin') {
    const definition = PRESENCE_BY_SURFACE[surface];
    if (!definition) return;
    if (presenceContext && !presenceContext.closed && presenceContext.surface === surface) {
      if (presenceContext.onlineRecorded) return;
      try {
        await withTimeout(sendRequest(config, definition.clientType, idToken, definition.prefix + '.online', {
          ...(presenceContext.config.business ? { business: presenceContext.config.business } : {}),
          sessionId: presenceContext.sessionId,
          reason
        }), 1200, '上線紀錄逾時。');
        presenceContext.onlineRecorded = true;
        presenceContext.lastSeenSignalAt = Date.now();
        schedulePresenceHeartbeat();
      } catch (error) {
        console.warn('presence online record failed', error);
      }
      return;
    }

    const context = {
      config: { ...config },
      surface,
      clientType: definition.clientType,
      prefix: definition.prefix,
      idToken: String(idToken || ''),
      portalIdle:idlePage?.marker(),
      sessionId: createPresenceSessionId(),
      onlineRecorded: false,
      lastSeenSignalAt: 0,
      closed: false
    };
    presenceContext = context;
    bindPresenceLifecycle();
    try {
      await withTimeout(sendRequest(config, context.clientType, context.idToken, context.prefix + '.online', {
        ...(context.config.business ? { business: context.config.business } : {}),
        sessionId: context.sessionId,
        reason
      }), 1200, '上線紀錄逾時。');
      context.onlineRecorded = true;
      context.lastSeenSignalAt = Date.now();
    } catch (error) {
      console.warn('presence online record failed', error);
    } finally {
      schedulePresenceHeartbeat();
    }
  }

  function sendPresenceKeepalive(context, reason) {
    try {
      validateConfig(context.config, context.clientType);
      const endpoint = requestEndpoint(context.config, context.clientType, context.prefix + '.offline');
      if (!SUPABASE_FUNCTION_PATTERN.test(endpoint) || endpoint.includes('REPLACE_')) return Promise.resolve(null);
      const payload = {
        ...(context.config.business ? { business: context.config.business } : {}),
        sessionId: context.sessionId,
        reason,
        action: context.prefix + '.offline',
        clientType: context.clientType,
        idToken: currentPresenceIdToken(context),portalIdle:context.portalIdle
      };
      const jsonBody = JSON.stringify(payload);
      // Send a simple POST to avoid CORS preflight during WebView teardown.
      // The Edge Function validates LINE credentials in the body.
      if (navigator && typeof navigator.sendBeacon === 'function') {
        const beaconBody = new Blob([jsonBody], { type: 'text/plain;charset=UTF-8' });
        if (navigator.sendBeacon(endpoint, beaconBody)) return Promise.resolve(true);
      }
      return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        cache: 'no-store',
        keepalive: true,
        body: jsonBody
      }).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  async function stopPresence(reason = 'pagehide', keepalive = false) {
    const context = presenceContext;
    if (!context || context.closed) return;
    clearPresenceHeartbeat();
    context.closed = true;
    if (keepalive) {
      await sendPresenceKeepalive(context, reason);
      return;
    }
    try {
      await sendRequest(context.config, context.clientType, currentPresenceIdToken(context), context.prefix + '.offline', {
        sessionId: context.sessionId,
        reason
      });
    } catch (error) {
      console.warn('presence offline record failed', error);
    }
  }

  function isWriteAction(action) {
    return !READ_ACTIONS.has(action)
      && action !== 'admin.sync.status'
      && !/^user\.(member|points|event|calendar|booking)\.(session|sync)\.status$/.test(action);
  }

  function idleExpiredError() {
    return clientError('MEMBER_IDLE_EXPIRED', '登入工作階段已閒置逾時，請重新開啟此頁面。');
  }

  function idleAllowsRequest() {
    return !idleLocked && (!idlePage || sessions.size === 0 || idlePage.active());
  }

  function request(config, clientType, idToken, action, payload = {}) {
    if (clientType === 'admin' && window.NativeAdminWorkbench) return window.NativeAdminWorkbench.request(action, payload);
    if ((clientType !== 'admin'||idlePage) && !idleAllowsRequest()) return Promise.reject(idleExpiredError());
    const isWrite = isWriteAction(action);
    if (isWrite && clientType !== 'admin' && (window.MemberNativeSignupTutorial?.active?.()||window.NativePagePractice?.active?.())) return Promise.reject(clientError('PRACTICE_ONLY', '教學期間不會送出真實資料。'));
    if (isWrite) {
      pendingReads.clear();
      return sendRequest(config, clientType, idToken, action, payload).finally(() => pendingReads.clear());
    }
    // Credential checks must observe the current session or LINE access token,
    // even if a previous check with the same ID token is still pending.
    if (action.endsWith('.session.status') || action === 'user.member.oa.check') return sendRequest(config, clientType, idToken, action, payload);
    // Like the booking client, let the widget share monthly reads within one
    // binding only. The wire payload has no month or feature-grant revision.
    if (action === 'user.member.monthly-tier-benefits') return sendRequest(config, clientType, idToken, action, payload);
    // The usage view owns in-flight pages, including reselects after a grant change.
    if (action === 'admin.member-records.list' && payload.usagePage) return sendRequest(config, clientType, idToken, action, payload);
    const endpoint = requestEndpoint(config, clientType, action);
    const business = window.BusinessContext?.slug || config.business || '';
    const key = JSON.stringify([endpoint, config.supabasePublishableKey, business, window.BusinessContext?.generation || 0, clientType, idToken, action, payload]);
    const session = sessions.get(clientType);
    const existing = pendingReads.get(key);
    if (existing && existing.session === session) return existing.promise;
    const pending = sendRequest(config, clientType, idToken, action, payload).finally(() => {
      if (pendingReads.get(key)?.promise === pending) pendingReads.delete(key);
    });
    pendingReads.set(key, { session, promise: pending });
    return pending;
  }

  function requestEndpoint(config, clientType, action) {
    if (clientType === 'admin' && ['admin.booking.member-technicians.get','admin.booking.member-technicians.save'].includes(action)) {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/booking-admin-api';
    }
    if (clientType === 'admin' && action === 'admin.member-grants.add') {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/grant-automation';
    }
    if (String(action || '').startsWith('member.friend.') || String(action || '').startsWith('member.invitation.') || ['event.today-usable','member.received-bookings.list','member.referral.bind','points.transfer.options','points.transfer.receiver','points.transfer.create'].includes(action)) {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/member-growth-api';
    }
    if (clientType === 'admin' && String(action || '').startsWith('admin.booking.receipt.')) {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/booking-receipt-api';
    }
    if (['points', 'event', 'calendar'].includes(clientType) && action === 'user.member.monthly-tier-benefits') {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/member-profile-api';
    }
    if (clientType === 'member' && (action === 'user.member.bootstrap' || action === 'user.member.monthly-tier-benefits' || action === 'user.member.profile.save' || action === 'user.member.phone.send' || action === 'user.member.terms.accept' || action === 'user.member.card.open' || action === 'user.member.invitation.claim' || action === 'user.member.oa.check')) {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/member-profile-api';
    }
    if ((clientType === 'event' && action === 'user.event.member-activities') ||
        (clientType === 'calendar' && (action === 'user.calendar.bootstrap' || action === 'user.calendar.date.details'))) {
      return String(config.supabaseUrl || '').replace(/\/$/, '') + '/functions/v1/member-calendar-api';
    }
    return String(config.supabaseFunctionUrl || '').trim();
  }

  async function sendRequest(config, clientType, idToken, action, payload) {
    assertLegacyTenantScope();
    const snapshotStartedAt = Date.now();
    if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
    validateConfig(config, clientType);
    const startingSession = sessions.get(clientType);
    const currentRequestScope = () => JSON.stringify([config.supabaseUrl, config.supabaseFunctionUrl,
      config.supabasePublishableKey, window.BusinessContext?.slug || config.business || '', window.BusinessContext?.generation || 0]);
    const scopeAtStart = currentRequestScope();
    const endpoint = requestEndpoint(config, clientType, action);
    if (!SUPABASE_FUNCTION_PATTERN.test(endpoint) || endpoint.includes('REPLACE_')) {
      throw clientError('CONFIG_ERROR', '此功能的服務入口尚未設定，請聯絡總管理員。');
    }
    // LINE ID token authenticates identity, but the first membership join also
    // needs a user access token for the server to check the linked member OA.
    // Never persist this token or attach it to unrelated member requests.
    const verifiedJoinPayload = (action === 'user.member.profile.save' && payload?.accepted === true) || action === 'user.member.oa.check'
      ? { ...payload, lineAccessToken: typeof window.liff?.getAccessToken === 'function' ? (window.liff.getAccessToken() || '') : '' }
      : payload;
    const isWrite = isWriteAction(action);
    const timeoutMs = isWrite ? WRITE_TIMEOUT_MS : isFullBootstrap(clientType, action, payload) ? BOOTSTRAP_TIMEOUT_MS : READ_TIMEOUT_MS;
    const assertRequestScope = () => {
      if ((clientType !== 'admin'||idlePage) && !idleAllowsRequest()) throw idleExpiredError();
      if (sessions.get(clientType) !== startingSession || currentRequestScope() !== scopeAtStart) {
        throw clientError(isWrite ? 'API_RESPONSE_UNCERTAIN' : 'REQUEST_SCOPE_CHANGED',
          isWrite ? '商家或登入狀態已變更，無法確認這次操作結果；請先重新整理確認，請勿重複送出。' : '商家或登入狀態已變更，請重新整理後再試。');
      }
    };
    const attempts = isWrite || verifiedJoinPayload?.portalIdle?.operation==='touch' ? 1 : 2;
    const deadline = Date.now() + timeoutMs;
    let lastError;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      assertRequestScope();
      const remaining = isWrite ? WRITE_TIMEOUT_MS : Math.max(1, deadline - Date.now());
      if (!isWrite && remaining <= 1 && attempt > 0) break;
      try {
        const fetched = await fetchWithTimeout(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            'apikey': String(config.supabasePublishableKey)
          },
          cache: 'no-store',
          body: JSON.stringify({ ...verifiedJoinPayload, action, clientType, idToken, ...(idlePage||clientType!=='admin'?{portalIdle:verifiedJoinPayload?.portalIdle||idlePage?.marker(action.endsWith('.session.logout')?'end':'check')}: {}) })
        }, remaining, (response) => response.text());

        if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
        assertRequestScope();

        let data;
        try { data = JSON.parse(fetched.body); }
        catch {
          throw clientError(isWrite ? 'API_RESPONSE_UNCERTAIN' : 'API_RESPONSE_ERROR',
            isWrite ? '無法確認這次操作的回應；資料可能已更新，請先重新整理確認，請勿重複送出。' : '資料服務暫時未正常回應。');
        }

        const explicitFailure = data?.ok === false && typeof data.error?.code === 'string' && data.error.code.length > 0;
        if (!data || typeof data !== 'object' || Array.isArray(data)
          || (data.ok !== true && !explicitFailure) || (fetched.response.ok === false && data.ok === true)
          || (data.ok === true && (data.error != null || (isWrite && (!data.data || typeof data.data !== 'object' || Array.isArray(data.data)))))) {
          throw clientError(isWrite ? 'API_RESPONSE_UNCERTAIN' : 'API_RESPONSE_ERROR',
            isWrite ? '無法確認這次操作的回應；資料可能已更新，請先重新整理確認，請勿重複送出。' : '資料服務回應格式異常。');
        }
        if (explicitFailure) {
          const error = clientError(data && data.error && data.error.code || 'API_ERROR', data && data.error && data.error.message || '資料服務拒絕此請求。');
          error.status = Number(data && data.status || fetched.response.status || 0);
          error.details = data && data.error && data.error.details || null;
          if (error.code === 'TENANT_NOT_STARTED' && error.status === 403 && clientType !== 'admin' &&
              startingSession && startingSession.idToken === idToken) window.BusinessContext?.suspendWindow?.(config);
          // These checks require shop access, independent of any individual action grant.
          // Leave first-login identity recovery and the native workbench to their own handlers.
          const dashboard = clientType === 'admin' && !window.NativeAdminWorkbench && window.MemberAdminSession?.get?.();
          const adminAccessEnded = dashboard && dashboard.idToken === idToken && config.business &&
            dashboard.config.business === config.business && startingSession?.config.business === config.business &&
            window.BusinessContext?.slug === config.business &&
            ['admin.sync.status', 'admin.bootstrap', 'admin.session.status'].includes(action) &&
            error.status === 403 && ['BUSINESS_ADMIN_REQUIRED', 'PLATFORM_QUALIFICATION_REQUIRED', 'PLATFORM_QUALIFICATION_SUSPENDED'].includes(error.code);
          if (adminAccessEnded || ['SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REVOKED'].includes(error.code)) {
            const current = sessions.get(clientType);
            const currentScope = current && JSON.stringify([current.config.supabaseUrl, current.config.supabaseFunctionUrl,
              current.config.supabasePublishableKey, window.BusinessContext?.slug || current.config.business || '', window.BusinessContext?.generation || 0]);
            // A late denial belongs to the credential that made the request,
            // not a newly signed-in identity or a different merchant.
            if (!current ||
              (current === startingSession && current.idToken === idToken && currentScope === scopeAtStart)) {
              if (adminAccessEnded) terminateAccessSession('ADMIN_ACCESS_REVOKED');
              else if(error.code.startsWith('PORTAL_IDLE_')){
                if(!idlePage&&clientType==='admin'&&config.business)idlePage=window.MemberSurfaceIdle?.createPage({...config,portalIdleRole:'admin',portalIdlePolicyVersion:2},()=>{});
                idlePage?.invalidate();terminateAccessSession(clientType==='admin'?'ADMIN_IDLE_EXPIRED':'MEMBER_IDLE_EXPIRED');idlePage?.lock();
              }
              else terminateAccessSession(error.code, error.message);
            }
          }
          throw error;
        }
        if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
        assertRequestScope();
        if (startingSession && isFullBootstrap(clientType, action, payload)) {
          sessionDataDeadlines.set(startingSession, { at: nextDataRefreshAt(data.data || {}, snapshotStartedAt) });
        }
        return data.data || {};
      } catch (error) {
        if (error && error.code && !['REQUEST_TIMEOUT', 'NETWORK_ERROR', 'API_RESPONSE_ERROR'].includes(error.code)) throw error;
        const timedOut = Boolean(error && error.code === 'REQUEST_TIMEOUT');
        lastError = clientError(
          isWrite ? 'API_RESPONSE_UNCERTAIN' : timedOut ? 'SERVICE_TIMEOUT' : 'NETWORK_ERROR',
          isWrite
            ? '無法確認這次操作是否已送達；資料可能已更新，請先重新整理確認，請勿重複送出。'
            : timedOut ? '資料服務回應時間較長，已停止等待；請重新整理後再試。' : '目前無法連線資料服務，請檢查網路後重試。'
        );
      }
      const retryDelay = READ_RETRY_DELAY_MS * (attempt + 1);
      if (attempt < attempts - 1 && (isWrite || Date.now() + retryDelay < deadline)) await wait(retryDelay);
      else break;
    }
    throw lastError || clientError('API_RESPONSE_ERROR', '資料服務暫時未正常回應。');
  }

  function isFullBootstrap(clientType, action, payload) {
    if (action === 'admin.bootstrap') return clientType === 'admin' && !Boolean(payload && payload.lazy);
    return ({ member: 'user.member.bootstrap', points: 'user.pointcard.bootstrap', event: 'user.event.bootstrap', calendar: 'user.calendar.bootstrap' })[clientType] === action;
  }

  function taipeiDay() { return Math.floor((Date.now() + 8 * 3600000) / 86400000); }
  function nextDataRefreshAt(data = {}, snapshotStartedAt = Date.now()) {
    let next = (Math.floor((snapshotStartedAt + 8 * 3600000) / 86400000) + 1) * 86400000 - 8 * 3600000;
    const include = value => { const at = Date.parse(value || ''); if (at > snapshotStartedAt) next = Math.min(next, at); };
    for (const offer of Array.isArray(data.offers) ? data.offers : []) include(offer?.claim?.expiresAt);
    // Date-only ticket/card validity is inclusive; the daily boundary handles it.
    return next;
  }

  function consumeDataDeadline(session, observed) {
    // Only consume the snapshot actually refreshed. A new response may have
    // crossed its own expiry in transit and still needs one catch-up read.
    if (sessionDataDeadlines.get(session) === observed && observed?.at <= Date.now()) {
      sessionDataDeadlines.set(session, { at: nextDataRefreshAt() });
    }
  }

  function loadLegacyRealtimeAsset() {
    // Only the legacy branch reaches this loader. A scoped merchant uses the
    // authenticated revision endpoint, not this shared Realtime connection.
    if (typeof window.supabase?.createClient === 'function') return Promise.resolve(true);
    if (realtimeSdkPending) return realtimeSdkPending;
    const asset = document.getElementById?.('surface-realtime-sdk');
    if (!asset?.dataset.src || !asset?.dataset.integrity) return Promise.resolve(false);
    realtimeSdkPending = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = asset.dataset.src;
      script.integrity = asset.dataset.integrity;
      script.crossOrigin = 'anonymous';
      script.async = true;
      const finish = loaded => {
        window.clearTimeout(deadline);
        script.removeEventListener('load', onLoad);
        script.removeEventListener('error', onError);
        if (!loaded) script.remove();
        resolve(loaded);
      };
      const onLoad = () => finish(typeof window.supabase?.createClient === 'function');
      const onError = () => finish(false);
      // timer-policy: deadline; reason=limit failed optional legacy realtime asset download without blocking member views; cleanup=clear on load or error and remove failed script; test=tests/legacy_realtime_asset.test.js
      const deadline = window.setTimeout(onError, READ_TIMEOUT_MS);
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onError);
      try { document.head.append(script); } catch (_) { onError(); }
    }).finally(() => { realtimeSdkPending = null; });
    return realtimeSdkPending;
  }

  function realtimeClientFor(config) {
    if (config.realtimeEnabled === false) return null;
    const key = String(config.supabaseUrl) + '|' + String(config.supabasePublishableKey);
    if (realtimeClient && realtimeClientKey === key) return realtimeClient;
    if (!window.supabase || typeof window.supabase.createClient !== 'function') return null;
    realtimeClient = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });
    realtimeClientKey = key;
    return realtimeClient;
  }

  function emitRealtimeEvent(name, detail) {
    if (typeof window.CustomEvent !== 'function' || typeof window.dispatchEvent !== 'function') return;
    try { window.dispatchEvent(new window.CustomEvent(name, { detail: Object.freeze({ ...detail }) })); } catch (_) {}
  }

  function getRealtimeStatus(clientType) {
    return String(realtimeStatuses.get(String(clientType || '')) || '');
  }

  function subscribeRealtime(config, clientType, onUpdate) {
    validateConfig(config, clientType);
    const existing = realtimeSubscriptions.get(clientType);
    if (config.realtimeEnabled === false) { existing?.unsubscribe(); return () => {}; }
    if (typeof onUpdate !== 'function') return () => {};
    const subscriptionKey = JSON.stringify([config.supabaseUrl, config.supabaseFunctionUrl,
      config.supabasePublishableKey, config.business || '', sessions.get(clientType)?.idToken || '']);
    if (existing?.key === subscriptionKey) return existing.unsubscribe;
    if (existing) existing.unsubscribe();
    let disposed = false, pageHidden = Boolean(existing?.isPageHidden?.());
    // Broadcast is only an invalidation hint; authorization is checked by the
    // server for the current user, never inferred from an untrusted event.
    let sessionCheckPending = false;
    let sessionCheckQueued = false;
    let queuedLoginInvalidation = false;
    let sessionCheckGeneration = 0;
    let pendingSessionGeneration = 0;
    const verifyCurrentLogin = (queueIfPending = true, allowHidden = false) => {
      if (disposed || pageHidden || (document.visibilityState === 'hidden' && !allowHidden) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false) || clientType === 'admin' || isTerminatingAccess) return;
      if (sessionCheckPending) {
        if (queueIfPending || pendingSessionGeneration !== sessionCheckGeneration) sessionCheckQueued = true;
        if (allowHidden) queuedLoginInvalidation = true;
        return;
      }
      const active = sessions.get(clientType);
      if (!active || !active.idToken) return;
      sessionCheckPending = true;
      pendingSessionGeneration = sessionCheckGeneration;
      void sendRequest(active.config, clientType, active.idToken,
        'user.' + clientType + '.session.status', {}).catch(() => {}).finally(() => {
        sessionCheckPending = false;
        if (sessionCheckQueued && !disposed && !isTerminatingAccess) {
          const allowHidden = queuedLoginInvalidation;
          sessionCheckQueued = false;
          queuedLoginInvalidation = false;
          verifyCurrentLogin(true, allowHidden);
        }
      });
    };
    // Private business schemas use authenticated reconciliation. No shared
    // broadcast channel or anonymous subscription can carry another shop's data.
    const client = config.business ? null : realtimeClientFor(config);
    if (config.business) {
      // Private schemas never subscribe to the shared anonymous event feed.
      // Read an authorized opaque revision; reload full data only on change.
      let timer, pending = false, queued = false, revision;
      let generation = 0, pendingGeneration = 0, refreshing = false;
      let failures = 0, probes = 0, refreshes = 0;
      let dataDay = taipeiDay(), resumed = false, deadlineRefreshPending = false;
      const paused = () => pageHidden || document.visibilityState === 'hidden'
        || (typeof navigator !== 'undefined' && navigator.onLine === false);
      const status = value => {
        if (disposed || realtimeStatuses.get(clientType) === value) return;
        realtimeStatuses.set(clientType, value);
        emitRealtimeEvent('member-system:realtime-status', {clientType,status:value});
      };
      const schedule = delay => {
        if (disposed || paused()) return;
        if (timer !== undefined) window.clearTimeout(timer);
        timer = window.setTimeout(() => { timer = undefined; void probe(); }, delay);
      };
      const probe = async () => {
        if (disposed || paused()) return;
        if (pending) { queued = true; return; }
        const active = sessions.get(clientType);
        if (!active?.idToken) { schedule(10000); return; }
        queued = false;
        pending = true;
        pendingGeneration = generation;
        const stale = () => disposed || paused() || pendingGeneration !== generation;
        const started = Date.now();
        const reportTechnicianCount = count => {
          if (clientType==='admin' && active===sessions.get(clientType))
            emitRealtimeEvent('member-system:technician-review-count',{business:config.business,count,observedAt:started});
        };
        const reportMerchantUsage=usage=>{
          if(clientType==='admin'&&active===sessions.get(clientType))
            emitRealtimeEvent('member-system:merchant-usage',{business:config.business,usage,observedAt:started});
        };
        try {
          probes++;
          const action = clientType === 'admin' ? 'admin.sync.status' : 'user.' + clientType + '.sync.status';
          const current = await sendRequest(active.config, clientType, active.idToken, action, {business:config.business});
          if (stale()) return;
          if (typeof current.revision !== 'string' || current.revision.length > 120) throw Error('INVALID_SYNC_REVISION');
          const observedDeadline = sessionDataDeadlines.get(active);
          if (observedDeadline?.at <= Date.now()) deadlineRefreshPending = true;
          // Do not acknowledge recovery until the authenticated projection
          // completes, even if public discovery succeeds on the first attempt.
          if (clientType !== 'admin' && window.BusinessContext?.awaitingStart) revision = undefined;
          const changed = revision !== current.revision || resumed || dataDay !== taipeiDay() || deadlineRefreshPending
            || (clientType === 'member' && config.grantedFeatures?.membership === false);
          if (changed) {
            if (clientType !== 'admin') await window.BusinessContext?.refresh?.(active.config);
            if (stale()) return;
            // Child booking/receipt modules consume the same invalidation feed.
            emitRealtimeEvent('member-system:realtime-invalidation', {clientType,scope:clientType,eventType:clientType === 'admin' ? 'booking.receipt.reconcile' : 'business.reconcile'});
            refreshing = true;
            await onUpdate({clientType,eventTypes:[],reasons:['revision-changed']});
            if (stale()) return;
            revision = current.revision; refreshes++;
            dataDay = taipeiDay(); resumed = false; deadlineRefreshPending = false;
            // A bootstrap alone is insufficient: retain recovery until the
            // complete consumer projection succeeds.
            consumeDataDeadline(active, observedDeadline);
          }
          reportTechnicianCount(current.pendingTechnicianReviewCount);
          if(Object.hasOwn(current,'merchantUsage'))reportMerchantUsage(current.merchantUsage);
          failures = 0; status('SUBSCRIBED');
          emitRealtimeEvent('member-system:sync-metrics', {clientType,transport:'authenticated-revision',durationMs:Date.now()-started,changed,probes,refreshes});
        } catch (error) {
          if (!stale() && error?.code === 'FEATURE_DISABLED' && clientType !== 'admin') {
            // A signed denial takes effect even if public discovery fails.
            // Reopening can return the same revision as before revocation.
            if (clientType === 'event' && active === sessions.get(clientType)) {
              revision = undefined;
              window.BusinessContext?.suspendEvent?.(active.config);
            }
            if (clientType === 'member' && active === sessions.get(clientType)) {
              revision = undefined;
              window.BusinessContext?.suspendMember?.(active.config);
            }
            try { await window.BusinessContext?.refresh?.(active.config); } catch (_) {}
          }
          if (!stale()) {
            if (error?.status===401||error?.status===403) {reportTechnicianCount(null);reportMerchantUsage(null);}
            failures++; status('CHANNEL_ERROR');
          }
        }
        finally {
          pending = false; refreshing = false;
          if (!disposed && !paused()) {
            const next = queued ? 0 : Math.min(60000,30000 * 2 ** Math.min(failures,3));
            queued = false; schedule(next);
          }
        }
      };
      const resume = () => {
        if (disposed || paused()) return;
        if (pending) {
          // A current revision read can serve duplicate lifecycle signals. A
          // pre-suspension read or an ongoing full refresh needs one fresh check.
          if (pendingGeneration !== generation || refreshing) queued = true;
        } else schedule(0);
      };
      const suspend = () => {
        resumed = true;
        generation++;
        if (pending) queued = true;
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
      };
      const visibility = () => { if (paused()) suspend(); else resume(); };
      const pageHide = () => { pageHidden = true; suspend(); };
      const pageShow = () => { pageHidden = false; resume(); };
      let accessChannel;
      if (clientType === 'admin' && typeof window.BroadcastChannel === 'function') {
        try {
          accessChannel = new window.BroadcastChannel('platform-admin-access-v1');
          accessChannel.onmessage = ({data}) => {
            if (disposed || data !== 'qualification-removed') return;
            // A pre-removal probe cannot confirm current access. Queue one fresh
            // authenticated read, even if an earlier one is still in flight.
            generation++;
            resume();
          };
        } catch { /* The normal authenticated probes still run in restricted webviews. */ }
      }
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', pageHide);
      window.addEventListener('pageshow', pageShow);
      window.addEventListener('online', resume);
      window.addEventListener('offline', suspend);
      const unsubscribe = () => {
        if (disposed) return; disposed = true;
        accessChannel?.close();
        if (timer !== undefined) window.clearTimeout(timer);
        document.removeEventListener('visibilitychange', visibility);
        window.removeEventListener('pagehide', pageHide);
        window.removeEventListener('pageshow', pageShow);
        window.removeEventListener('online', resume);
        window.removeEventListener('offline', suspend);
        realtimeSubscriptions.delete(clientType); realtimeStatuses.delete(clientType);
        emitRealtimeEvent('member-system:realtime-status', {clientType,status:'CLOSED'});
      };
      realtimeSubscriptions.set(clientType,{unsubscribe,key:subscriptionKey,isPageHidden:()=>pageHidden}); status('SYNCING'); schedule(0);
      return unsubscribe;
    }
    if (!client) {
      // When the Realtime SDK/CDN is unavailable, keep member data synchronized
      // through the existing authenticated bootstrap instead of requiring reload.
      let pending = false;
      let upgraded = null;
      const refresh = () => {
        if (disposed || document.visibilityState === 'hidden' ||
          (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        verifyCurrentLogin(false);
        if (pending) return;
        pending = true;
        Promise.resolve().then(() => {
          if (!disposed) return onUpdate({ clientType, eventTypes: [], reasons: ['periodic-reconcile'] });
        }).catch(() => {}).finally(() => { pending = false; });
      };
      const interval = typeof window.setInterval === 'function'
        ? window.setInterval(refresh, 30000) : undefined;
      const onResume = (event) => {
        if (document.visibilityState === 'hidden' || event?.persisted) sessionCheckGeneration += 1;
        refresh();
      };
      document.addEventListener('visibilitychange', onResume);
      window.addEventListener('pageshow', onResume);
      window.addEventListener('online', onResume);
      const unsubscribe = () => {
        if (upgraded) { upgraded(); return; }
        if (disposed) return;
        disposed = true;
        if (interval !== undefined) window.clearInterval(interval);
        document.removeEventListener('visibilitychange', onResume);
        window.removeEventListener('pageshow', onResume);
        window.removeEventListener('online', onResume);
        realtimeSubscriptions.delete(clientType);
      };
      realtimeSubscriptions.set(clientType, { unsubscribe, key: subscriptionKey });
      if (document.getElementById?.('surface-realtime-sdk')) {
        const session = sessions.get(clientType);
        void loadLegacyRealtimeAsset().then(ready => {
          // Leave the fallback attached if the optional library failed or the
          // page changed account while downloading.
          if (!ready || disposed || sessions.get(clientType) !== session ||
            realtimeSubscriptions.get(clientType)?.unsubscribe !== unsubscribe || !realtimeClientFor(config)) return;
          unsubscribe();
          upgraded = subscribeRealtime(config, clientType, onUpdate);
        }).catch(() => {});
      }
      return unsubscribe;
    }

    let timer;
    let pending = false;
    let queued = false;
    let lastRefreshAt = -Infinity;
    let subscribedOnce = false;
    let safetySyncTimer;
    let deadlineRefreshPending = false;
    let channel = null, channelGeneration = 0, removingChannel = null;
    const SAFETY_SYNC_MS = 30000;
    const queuedEventTypes = new Set();
    const queuedReasons = new Set();
    const isPaused = () => pageHidden || (document.visibilityState === 'hidden')
      || (typeof navigator !== 'undefined' && navigator.onLine === false);

    // Realtime, reconnect and page-resume signals share one refresh queue.
    // Preserve one trailing refresh when data changes during an active request.
    const schedule = (delayMs = 650, context = {}) => {
      if (disposed) return;
      const eventType = String(context.eventType || '').trim();
      const reason = String(context.reason || '').trim();
      if (eventType) queuedEventTypes.add(eventType);
      if (reason) queuedReasons.add(reason);
      queued = true;
      if (pending || timer !== undefined || isPaused()) return;
      const waitMs = Math.max(delayMs, 1500 - (Date.now() - lastRefreshAt));
      timer = window.setTimeout(runRefresh, waitMs);
    };
    const runRefresh = () => {
      timer = undefined;
      if (disposed || isPaused() || pending) return;
      queued = false;
      pending = true;
      lastRefreshAt = Date.now();
      const active = sessions.get(clientType);
      const observedDeadline = sessionDataDeadlines.get(active);
      if (observedDeadline?.at <= Date.now()) deadlineRefreshPending = true;
      const context = Object.freeze({
        clientType,
        eventTypes: Object.freeze([...queuedEventTypes]),
        reasons: Object.freeze([...queuedReasons]),
      });
      queuedEventTypes.clear();
      queuedReasons.clear();
      Promise.resolve().then(() => {
        if (!disposed) return onUpdate(context);
      }).then(() => {
        if (!disposed && sessions.get(clientType) === active) {
          deadlineRefreshPending = false;
          consumeDataDeadline(active, observedDeadline);
        }
      }).catch(() => {}).finally(() => {
        pending = false;
        if (queued && !disposed) schedule(0);
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        connectChannel();
        verifyCurrentLogin(false);
        schedule(0, { reason: 'visibility' });
      } else sessionCheckGeneration += 1;
    };
    const onPageShow = (event) => {
      pageHidden = false;
      connectChannel();
      if (event?.persisted) sessionCheckGeneration += 1;
      verifyCurrentLogin(false);
      schedule(0, { reason: event && event.persisted ? 'bfcache' : 'pageshow' });
    };
    const onOnline = () => {
      connectChannel();
      verifyCurrentLogin(false);
      schedule(0, { reason: 'online' });
    };
    const suspendChannel = () => {
      sessionCheckGeneration += 1;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      disconnectChannel();
    };
    const onPageHide = () => { pageHidden = true; suspendChannel(); };
    function disconnectChannel(reconnect = true) {
      const previous = channel;
      channel = null; channelGeneration += 1;
      if (!previous) return;
      if (!disposed) {
        realtimeStatuses.set(clientType, 'SUSPENDED');
        emitRealtimeEvent('member-system:realtime-status', { clientType, status: 'SUSPENDED' });
      }
      try {
        const removal = Promise.allSettled([realtimeChannelRemovals.get(client), client.removeChannel(previous)]);
        realtimeChannelRemovals.set(client, removal); removingChannel = removal;
        void removal.then(() => {
          if (realtimeChannelRemovals.get(client) === removal) realtimeChannelRemovals.delete(client);
          if (removingChannel === removal) removingChannel = null;
          if (reconnect) connectChannel();
        }).catch(() => {});
      } catch (_) {}
    }
    // Keep login verification independent of data invalidation. Healthy sockets
    // deliver data events; a disconnected socket uses visible-page recovery.
    // A known ticket expiry/day deadline is also an actual state transition.
    // setInterval is native in the deployed browser; unit-test timer shims only
    // implement setTimeout and should not count the independent reconciliation clock.
    if (typeof window.setInterval === 'function') {
      safetySyncTimer = window.setInterval(() => {
        if (!disposed && !isPaused()) {
          verifyCurrentLogin(false);
          const active = sessions.get(clientType);
          if (realtimeStatuses.get(clientType) !== 'SUBSCRIBED' || deadlineRefreshPending || sessionDataDeadlines.get(active)?.at <= Date.now()) schedule(0, { reason: 'periodic-reconcile' });
        }
      }, SAFETY_SYNC_MS);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', suspendChannel);
    window.addEventListener('pagehide', onPageHide);

    function connectChannel() {
      if (disposed || isPaused() || channel) return;
      const removal = realtimeChannelRemovals.get(client);
      if (removal) {
        if (removingChannel !== removal) {
          removingChannel = removal;
          void removal.then(() => { removingChannel = null; connectChannel(); }).catch(() => {});
        }
        return;
      }
      const generation = ++channelGeneration;
      try {
      channel = client.channel(`member-system-${clientType}-${++realtimeChannelSequence}`);
      channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'realtime_events' }, (payload) => {
        if (disposed || generation !== channelGeneration) return;
        const row = payload && payload.new && typeof payload.new === 'object' ? payload.new : {};
        const scope = String(row.scope || '');
        if (scope !== 'all' && scope !== clientType) return;
        const eventType = String(row.event_type || '');
        emitRealtimeEvent('member-system:realtime-invalidation', { clientType, scope, eventType });
        if (eventType === 'member.login.replaced') verifyCurrentLogin(true, true);
        else schedule(650, { reason: 'realtime', eventType });
      })
      .subscribe((status) => {
        if (disposed || generation !== channelGeneration) return;
        const nextStatus = String(status || '');
        realtimeStatuses.set(clientType, nextStatus);
        emitRealtimeEvent('member-system:realtime-status', { clientType, status: nextStatus });
        if (status !== 'SUBSCRIBED') {
          // Do not rely on a full page reload when mobile Realtime disconnects.
          schedule(0, { reason: 'realtime-disconnected' });
          return;
        }
        if (subscribedOnce) {
          verifyCurrentLogin(false);
          schedule(0, { reason: 'reconnect' });
        } else subscribedOnce = true;
      });
      } catch (_) {
        disconnectChannel(false);
        realtimeStatuses.set(clientType, 'CHANNEL_ERROR');
        emitRealtimeEvent('member-system:realtime-status', { clientType, status: 'CHANNEL_ERROR' });
        schedule(0, { reason: 'realtime-disconnected' });
      }
    }
    connectChannel();

    const unsubscribe = () => {
      if (disposed) return;
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (safetySyncTimer !== undefined) window.clearInterval(safetySyncTimer);
      queued = false;
      queuedEventTypes.clear();
      queuedReasons.clear();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', suspendChannel);
      window.removeEventListener('pagehide', onPageHide);
      realtimeSubscriptions.delete(clientType);
      realtimeStatuses.delete(clientType);
      emitRealtimeEvent('member-system:realtime-status', { clientType, status: 'CLOSED' });
      disconnectChannel();
    };
    realtimeSubscriptions.set(clientType, { unsubscribe, key: subscriptionKey, isPageHidden: () => pageHidden });
    return unsubscribe;
  }

  async function fetchWithTimeout(url, options, timeoutMs, readBody) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const schedule = typeof window.setTimeout === 'function' ? window.setTimeout.bind(window) : typeof setTimeout === 'function' ? setTimeout : null;
    const cancel = typeof window.clearTimeout === 'function' ? window.clearTimeout.bind(window) : typeof clearTimeout === 'function' ? clearTimeout : null;
    let timer;
    const requestOptions = controller ? { ...options, signal: controller.signal } : options;
    if (!schedule) throw clientError('NETWORK_ERROR', '瀏覽器不支援計時器。');
    try {
      return await Promise.race([
        (async () => {
          const response = await fetch(url, requestOptions);
          return { response, body: typeof readBody === 'function' ? await readBody(response) : undefined };
        })(),
        new Promise((_, reject) => {
          timer = schedule(() => {
            if (controller) controller.abort();
            reject(clientError('REQUEST_TIMEOUT', '資料服務回應逾時。'));
          }, timeoutMs);
        })
      ]);
    } catch (error) {
      if (error && error.code) throw error;
      throw clientError('NETWORK_ERROR', '目前無法連線資料服務。');
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }

  function withTimeout(promise, timeoutMs, message) {
    const schedule = typeof window.setTimeout === 'function' ? window.setTimeout.bind(window) : typeof setTimeout === 'function' ? setTimeout : null;
    const cancel = typeof window.clearTimeout === 'function' ? window.clearTimeout.bind(window) : typeof clearTimeout === 'function' ? clearTimeout : null;
    if (!schedule) return promise;
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = schedule(() => reject(clientError('REQUEST_TIMEOUT', message || '等待逾時。')), timeoutMs); })
    ]).finally(() => { if (timer !== undefined && cancel) cancel(timer); });
  }

  function wait(ms) {
    const schedule = typeof window.setTimeout === 'function' ? window.setTimeout.bind(window) : typeof setTimeout === 'function' ? setTimeout : null;
    return schedule ? new Promise((resolve) => schedule(resolve, ms)) : Promise.resolve();
  }

  function bindDialogKeyboard() {
    // 保留既有呼叫介面；焦點管理統一由共用 dialog-accessibility.js 初始化。
  }

  function terminateAccessSession(code, message) {
    if (isTerminatingAccess) return;
    idleLocked = ['MEMBER_IDLE_EXPIRED','ADMIN_IDLE_EXPIRED'].includes(code);
    if (code==='MEMBER_IDLE_EXPIRED') void stopPresence('logout', true);
    idlePage?.stop();
    isTerminatingAccess = true;
    if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new window.CustomEvent('member:access-ended', { detail: { code } }));
    document.querySelectorAll?.('[role=dialog], #memberView, #pointsView, #eventView, #calendarView, #bookingView, #adminView').forEach(node => node.classList.add('hidden'));
    if (['SESSION_REPLACED', 'SESSION_REVOKED', 'MEMBER_REMOVED'].includes(code)) {
      try { window.localStorage.setItem(LOGIN_REGISTERED_KEY, 'replaced'); } catch (_) {}
    }
    for (const entry of realtimeSubscriptions.values()) {
      try { entry.unsubscribe(); } catch (_) {}
    }
    pendingReads.clear();
    sessions.clear();
    clearPresenceHeartbeat();
    if (presenceContext) presenceContext.closed = true;

    // Losing one shop does not end the LINE login or another independent role.
    if (idleLocked || code === 'ADMIN_ACCESS_REVOKED') return;

    const isRevoked = ['SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED'].includes(code);
    const notice = isRevoked
      ? (String(message || '').trim() || '您的登入工作階段已由管理員強制結束，請重新登入。')
      : (String(message || '').trim() || '系統目前維護中，將關閉此頁面。');

    try { window.alert(notice); } catch (_) {}

    if (window.liff && typeof window.liff.isLoggedIn === 'function' && window.liff.isLoggedIn()) {
      try { window.liff.logout(); } catch (_) {}
    }

    if (window.liff && typeof window.liff.closeWindow === 'function') {
      try {
        window.liff.closeWindow();
        return;
      } catch (_) {}
    }

    try { window.close(); } catch (_) {}
    try {
      if (!window.closed && window.location && typeof window.location.replace === 'function') {
        window.location.replace('about:blank');
      }
    } catch (_) {}
  }

  async function logout() {
    const idleEnd=idlePage?.marker('end');
    idlePage?.invalidate();
    idlePage = null;
    try {
      const active = [...sessions.entries()].find(([_, value]) => value && value.idToken);
      if (active && active[0] !== 'admin') {
        const [surface, value] = active;
        try {
          await sendRequest(value.config, surface, value.idToken,
            'user.' + surface + '.session.logout', {portalIdle:idleEnd});
        } catch (_) {}
      }
      // Configured ordinary admin logout ends only its role-scoped idle
      // marker; the separate member single-device logout stays untouched.
      if(active&&active[0]==='admin'&&idleEnd){const [,value]=active;try{await sendRequest(value.config,'admin',value.idToken,'admin.session.logout',{portalIdle:idleEnd});}catch(_){}}
      try { await withTimeout(stopPresence('logout', true), 1200, '上下線紀錄逾時。'); } catch (_) {}
      try { window.localStorage.removeItem(LOGIN_REGISTERED_KEY); window.localStorage.removeItem(LOGIN_BROWSER_KEY); } catch (_) {}
      sessions.clear();
      if (window.liff && window.liff.isLoggedIn()) window.liff.logout();
    } finally { window.location.reload(); }
  }

  function openMemberJoin(config) {
    const memberLiffId = String(config && config.memberLiffId || '').trim();
    let url;
    if (/^[A-Za-z0-9_-]{1,100}$/.test(memberLiffId)) {
      url = `https://liff.line.me/${encodeURIComponent(memberLiffId)}` + (config.business ? `?business=${encodeURIComponent(config.business)}` : "");
    } else {
      // A feature-scoped response may omit membership's separate LINE identity.
      // Let the same merchant's membership page discover its own saved LIFF.
      const business = String(config && config.business || '');
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business)) return false;
      const entry = new URL('/member/', window.location.href);
      entry.searchParams.set('business', business);
      url = entry.href;
    }
    // Only carry a fixed first-party entry key, never a URL, LIFF ID, or
    // the originating page's query string/authentication data.
    const surface = /^\/(booking|points|event|calendar)(?:\/|\/index\.html)?$/.exec(new URL(window.location.href).pathname)?.[1];
    if (surface) {
      window.BusinessContext?.rememberMemberJoin?.(surface, config?.business);
      const join = new URL(url);
      join.searchParams.set('joinFrom', surface);
      url = join.href;
    }
    if (window.liff && typeof window.liff.openWindow === 'function') {
      window.liff.openWindow({ url, external: false });
      return true;
    }
    window.location.assign(url);
    return true;
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value ? String(value) : '—';
    return new Intl.DateTimeFormat('zh-Hant-TW', { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value ? String(value) : '—';
    return new Intl.DateTimeFormat('zh-Hant-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
  }

  function initials(name) {
    const text = String(name || '會員').trim();
    return Array.from(text).slice(0, 2).join('') || '會員';
  }


  function purgeLegacySyncCache() {
    const cleanupKey = 'lumen-legacy-sync-cache-cleaned-v1';
    try {
      if (window.localStorage?.getItem(cleanupKey) === '1') return;
      if (!window.indexedDB || typeof window.indexedDB.deleteDatabase !== 'function') {
        window.localStorage?.setItem(cleanupKey, '1');
        return;
      }
      const request = window.indexedDB.deleteDatabase('MembershipSystemSyncCache');
      if (request && typeof request === 'object') {
        request.onsuccess = () => { try { window.localStorage?.setItem(cleanupKey, '1'); } catch (_) {} };
      }
    } catch (_) {}
  }

  purgeLegacySyncCache();

  window.MemberSystem = Object.freeze({
    bindDialogKeyboard, clientError, startMemberPresence, startSurfacePresence, loadConfig, validateConfig, initializeLine, signIn, getSession, request,
    subscribeRealtime, getRealtimeStatus, logout, terminateAccessSession, openMemberJoin, formatDate, formatDateTime, initials
  });
})();

