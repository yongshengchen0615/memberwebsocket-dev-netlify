(() => {
  'use strict';

  const REQUEST_TIMEOUT_MS = 15000;
  const MIN_RESYNC_INTERVAL_MS = 1500;
  const UNSHARED_READ_ACTIONS = new Set([
    'user.member.monthly-tier-benefits', 'user.booking.session.status',
    'user.booking.sync.status', 'admin.sync.status',
    'admin.booking.bootstrap', 'admin.booking.slots',
  ]);
  // Share only reads that are already safe to repeat. Never merge mutations or
  // login status checks: a takeover during a check needs a fresh server result.
  const SHARED_READ_ACTIONS = new Set([
    'user.booking.bootstrap', 'user.booking.no-show-history', 'user.booking.slots', 'user.booking.benefits',
    'user.booking.receipt.list', 'user.booking.receipt.options', 'user.member.bootstrap',
    'user.booking.group.bootstrap', 'user.booking.group.slots',
    'member.list',
  ]);
  const pendingReads = new Map();
  const realtimeSubscriptions = new Map();
  let storageSdkPending = null;
  let realtimeClient = null;
  let realtimeClientKey = '';
  let realtimeChannelSequence = 0;
  const realtimeChannelRemovals = new WeakMap();
  let presenceContext = null;
  let authenticatedSession = null;
  let presenceHooksBound = false;
  let presenceHeartbeatTimer = null;
  let isTerminatingAccess = false;
  let idlePage = null;
  let idleLocked = false;
  const PRESENCE_HEARTBEAT_MS = 30_000;
  const PRESENCE_RESUME_SIGNAL_MS = 60_000;

  function clientError(code, message, details = null) {
    const error = new Error(message);
    error.code = code;
    error.details = details;
    return error;
  }

  function ensureBookingStorageSdk() {
    if (typeof window.supabase?.createClient === 'function') return Promise.resolve(window.supabase);
    if (storageSdkPending) return storageSdkPending;
    const source = document.getElementById?.('booking-supabase-sdk');
    if (!source?.dataset.src || !source?.dataset.integrity) {
      return Promise.reject(clientError('BOOKING_STORAGE_UNAVAILABLE', '無法載入安全上傳元件，請重新整理後再試。'));
    }
    storageSdkPending = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source.dataset.src;
      script.integrity = source.dataset.integrity;
      script.crossOrigin = 'anonymous';
      script.async = true;
      const onError = () => {
        cleanup();
        script.remove();
        reject(clientError('BOOKING_STORAGE_UNAVAILABLE', '無法載入安全上傳元件，請確認連線後重試。'));
      };
      const onLoad = () => {
        if (typeof window.supabase?.createClient !== 'function') return onError();
        cleanup();
        resolve(window.supabase);
      };
      const cleanup = () => {
        window.clearTimeout(deadline);
        script.removeEventListener('load', onLoad);
        script.removeEventListener('error', onError);
      };
      // timer-policy: deadline; reason=bound delayed optional storage SDK loading so receipt retry never waits indefinitely; cleanup=clear deadline and listeners on load error or timeout; test=tests/booking_lazy_sdk.test.js
      const deadline = window.setTimeout(onError, REQUEST_TIMEOUT_MS);
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onError);
      try { document.head.append(script); } catch (_) { onError(); }
    }).finally(() => { storageSdkPending = null; });
    return storageSdkPending;
  }

  async function loadConfig() {
    let config = window.BusinessContext?.readEmbeddedConfig?.();
    if (!config) {
      const depth = window.location.pathname.includes('/booking/admin/') ? '../../config.json' : '../config.json';
      try {
        const response = await fetch(`${depth}?v=booking-20260910-3`, { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!response.ok) throw new Error();
        config = await response.json();
      } catch {
        throw clientError('CONFIG_LOAD_FAILED', '無法載入預約設定，請確認連線後重新整理。');
      }
    }
    if (!config.supabaseUrl || !config.supabasePublishableKey) throw clientError('CONFIG_INVALID', '預約服務設定尚未完成，請聯絡店家。');
    if(window.BusinessContext)await window.BusinessContext.configure(config);
    return config;
  }

  async function initializeLine(liffId) {
    let timer;
    try {
      await Promise.race([
        window.liff.init({ liffId }),
        new Promise((_, reject) => {
          // timer-policy: deadline; reason=bound LINE initialization without authorizing a late SDK result; cleanup=finally; test=booking_fresh_login.test.js
          timer=window.setTimeout(() => reject(clientError('LIFF_INIT_TIMEOUT','LINE 初始化逾時，請重新開啟預約頁面。')),8000);
        })
      ]);
    } catch (error) {
      if (error?.code==='LIFF_INIT_TIMEOUT') throw error;
      throw clientError('LIFF_INIT_ERROR','LIFF 初始化失敗，請重新開啟預約頁面。');
    } finally {
      if (timer!==undefined) window.clearTimeout(timer);
    }
  }

  function idleExpiredError() {
    return clientError('MEMBER_IDLE_EXPIRED', '登入工作階段已閒置逾時，請重新開啟此頁面。');
  }

  function idleAllowsRequest() {
    return !idleLocked && (!idlePage || !authenticatedSession || idlePage.active());
  }

  function prepareIdleSignIn(config) {
    if (!window.MemberSurfaceIdle) return null;
    idlePage ??= window.MemberSurfaceIdle.createPage(config, () => terminateAccessSession('MEMBER_IDLE_EXPIRED'),portalIdle=>{
      if(!authenticatedSession)return;const {config:activeConfig,idToken}=authenticatedSession;
      return postJson(String(activeConfig.supabaseUrl).replace(/\/$/,'')+'/functions/v1/api',activeConfig,{action:'user.booking.session.status',clientType:'booking',idToken,portalIdle},'登入連線');
    });
    return idlePage.prepare();
  }

  async function signIn(config, clientType, options) {
    const isAdmin = clientType === 'admin';
    const isBooking = clientType === 'booking';
    const liffId = isAdmin ? config.adminLiffId : isBooking ? config.bookingLiffId : config.memberLiffId;
    const label = isAdmin ? '管理端' : isBooking ? '預約' : '會員';
    if (!liffId) throw clientError('LIFF_CONFIG_MISSING', `尚未設定${label} LIFF ID。` + (isAdmin ? '' : '請使用商家專屬入口，並請管理員在商家的 LINE 設定完成此功能入口。'));
    if (!window.liff) throw clientError('LIFF_SDK_MISSING', 'LINE LIFF SDK 尚未載入。');
    const pendingIdle = isAdmin ? null : prepareIdleSignIn(config);
    const idleAttempt = pendingIdle ? await pendingIdle : null;
    await initializeLine(liffId);
    if (!window.liff.isLoggedIn()) {
      window.liff.login({ redirectUri: window.location.href });
      return new Promise(() => {});
    }
    const idToken = window.liff.getIDToken();
    if (!idToken) throw clientError('LIFF_ID_TOKEN_MISSING', '無法取得 LINE 登入憑證，請重新登入。');
    return await completeSignIn(config, clientType, idToken, { ...options, idleAttempt });
  }

  // Shared completion for standard signIn() and booking/liff-fresh-login.js.
  // Claim first, then bind the exact granted token for booking receipts,
  // snapshot geofences, and resumed WebViews; never infer authentication
  // from Presence, which intentionally ends when LINE is backgrounded.
  async function completeSignIn(config, clientType, idToken, { deferPresence = false, idleAttempt = null } = {}) {
    if (clientType === 'admin') return idToken;
    if (clientType !== 'booking' && clientType !== 'member') {
      throw clientError('CLIENT_TYPE_MISMATCH', '登入頁面類型不正確。');
    }
    if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
    const token = String(idToken || '');
    const isTestSession = Boolean(window.TestModeClient?.getSessionToken?.());
    if (!token && !isTestSession) throw clientError('AUTH_REQUIRED', '無法取得 LINE 登入憑證，請重新登入。');
    try {
      if (!isTestSession) {
        const claim=a=>claimBrowserSession(config,clientType,token,a);
        if(idleAttempt&&idlePage?.claim)await idlePage.claim(idleAttempt,claim);else await claim(idleAttempt);
      }
      if (idleAttempt && !idlePage.start(idleAttempt)) throw idleExpiredError();
    } catch (error) {
      if(error?.code?.startsWith('PORTAL_IDLE_'))idlePage?.invalidate(idleAttempt);
      if (idleAttempt?.resume || error?.code === 'MEMBER_IDLE_EXPIRED'||error?.code?.startsWith('PORTAL_IDLE_')) idlePage?.lock();
      throw error;
    }
    authenticatedSession = { config, idToken: token };
    if (!deferPresence) {
      if (clientType === 'booking') await startPresence(config, clientType, token);
    }
    return token;
  }

  function startBookingPresence(config, idToken) {
    if (isTerminatingAccess || authenticatedSession?.config !== config || authenticatedSession?.idToken !== idToken) return;
    void startPresence(config, 'booking', idToken).catch(() => {});
  }

  const LOGIN_BROWSER_KEY = 'member-login-browser-v1' + (window.BusinessContext?.slug ? ':'+window.BusinessContext.slug : '');
  const LOGIN_REGISTERED_KEY = 'member-login-registered-v1' + (window.BusinessContext?.slug ? ':'+window.BusinessContext.slug : '');

  async function claimBrowserSession(config, clientType, idToken,idleAttempt) {
    if (clientType === 'admin') return;
    let key;
    try {
      key = window.localStorage.getItem(LOGIN_BROWSER_KEY);
      if (!key) {
        key = window.crypto.randomUUID() + window.crypto.randomUUID();
        window.localStorage.setItem(LOGIN_BROWSER_KEY, key);
      }
      if (!/^[a-f0-9-]{72}$/.test(key)) throw new Error('invalid browser key');
    } catch (_) {
      throw clientError('AUTH_STORAGE_UNAVAILABLE', '無法安全保存登入連線，請允許本網站使用瀏覽器儲存空間。');
    }
    // New authenticated LIFF entry always claims a new login, silently.
    // An outdated LINE token cannot take over: the database rejects stale iat.
    await postJson(String(config.supabaseUrl).replace(/\/$/, '') + '/functions/v1/api', config,
      { action:'user.' + clientType + '.session.claim', clientType, idToken, browserKey:key, mode:'login',portalIdle:idlePage?.marker('begin',idleAttempt) },
      '登入連線', { write:true });
    window.localStorage.setItem(LOGIN_REGISTERED_KEY, '1');
  }

  async function sendMemberChatMessage(message) {
    const text = String(message || '').trim().slice(0, 4800);
    if (!text) return { sent: false, reason: 'empty' };
    if (!window.liff || typeof window.liff.isInClient !== 'function' || !window.liff.isInClient()) {
      return { sent: false, reason: 'not_in_line_chat' };
    }
    if (typeof window.liff.sendMessages !== 'function') {
      return { sent: false, reason: 'send_messages_unavailable' };
    }
    try {
      await window.liff.sendMessages([{ type: 'text', text }]);
      return { sent: true, reason: '' };
    } catch (error) {
      console.warn('booking member chat message failed', error?.code || error?.message || error);
      return { sent: false, reason: 'send_failed' };
    }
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
    // Use the token that was granted at login, not an unclaimed LIFF refresh.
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
        await startPresence(context.config, 'booking', currentPresenceIdToken(context), 'relogin');
        return;
      }
      const response = await Promise.race([
        sendPresence(context, 'heartbeat', 'heartbeat'),
        new Promise((resolve) => window.setTimeout(() => resolve(null), 1200))
      ]);
      if (response && response.ok) context.lastSeenSignalAt = Date.now();
    } finally {
      schedulePresenceHeartbeat();
    }
  }

  async function handleRevokedPresenceResponse(response,context) {
    try {
      const payload = await response.json();
      const code = String(payload?.error?.code || '');
      const current=authenticatedSession;if(!current||current.idToken!==context.idToken||current.config.business!==context.config.business)return;
      if(['PORTAL_IDLE_REQUIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REVOKED'].includes(code)){idlePage?.invalidate();terminateAccessSession('MEMBER_IDLE_EXPIRED');idlePage?.lock();return;}
      if (['SESSION_REPLACED', 'SESSION_REVOKED', 'MEMBER_REMOVED'].includes(code)) terminateAccessSession(code, payload.error.message);
    } catch (_) {}
  }

  function bindPresenceLifecycle() {
    if (presenceHooksBound) return;
    presenceHooksBound = true;
    window.addEventListener('pagehide', (event) => {
      clearPresenceHeartbeat();
      void stopPresence(event && event.persisted ? 'bfcache' : 'pagehide');
    });
    window.addEventListener('pageshow', (event) => {
      if (!event || !event.persisted || !presenceContext || !presenceContext.closed) return;
      const previous = presenceContext;
      presenceContext = null;
      void startPresence(previous.config, 'booking', currentPresenceIdToken(previous), 'resume');
    });
    document.addEventListener('visibilitychange', () => {
      const context = presenceContext;
      if (!context) return;
      // LIFF close is not guaranteed to dispatch pagehide on every LINE WebView.
      if (document.visibilityState !== 'visible') {
        void stopPresence('hidden');
        return;
      }
      if (context.closed) {
        presenceContext = null;
        void startPresence(context.config, 'booking', currentPresenceIdToken(context), 'resume');
        return;
      }
      if (Date.now() - Number(context.lastSeenSignalAt || 0) >= PRESENCE_RESUME_SIGNAL_MS) {
        context.onlineRecorded = false;
        void startPresence(context.config, 'booking', currentPresenceIdToken(context), 'resume');
      } else {
        void heartbeatPresence();
      }
    });
  }

  function presenceBody(context, event, reason) {
    const payload = {
      ...(context.config.business ? { business: context.config.business } : {}),
      sessionId: context.sessionId,
      reason,
      action: 'user.booking.presence.' + event,
      clientType: 'booking',
      idToken: currentPresenceIdToken(context),portalIdle:context.portalIdle
    };
    return window.TestModeClient && typeof window.TestModeClient.payload === 'function'
      ? window.TestModeClient.payload(payload)
      : payload;
  }

  function sendPresence(context, event, reason) {
    const endpoint = String(context.config.supabaseFunctionUrl || '').trim();
    if (!endpoint) return Promise.resolve(null);
    return fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': String(context.config.supabasePublishableKey)
      },
      cache: 'no-store',
      keepalive: true,
      body: JSON.stringify(presenceBody(context, event, reason))
    }).then(async response => {
      if (response?.status === 401) await handleRevokedPresenceResponse(response.clone(),context);
      return response;
    }).catch(() => null);
  }

  async function startPresence(config, clientType, idToken, reason = 'signin') {
    if (clientType !== 'booking') return;
    if (presenceContext && !presenceContext.closed) {
      if (presenceContext.onlineRecorded) return;
      const response = await Promise.race([
        sendPresence(presenceContext, 'online', reason),
        new Promise((resolve) => window.setTimeout(() => resolve(null), 1200))
      ]);
      presenceContext.onlineRecorded = Boolean(response && response.ok);
      if (presenceContext.onlineRecorded) presenceContext.lastSeenSignalAt = Date.now();
      schedulePresenceHeartbeat();
      return;
    }
    const context = {
      config: { ...config },
      idToken: String(idToken || ''),
      portalIdle:idlePage?.marker(),
      sessionId: createPresenceSessionId(),
      onlineRecorded: false,
      lastSeenSignalAt: 0,
      closed: false
    };
    presenceContext = context;
    bindPresenceLifecycle();
    const response = await Promise.race([
      sendPresence(context, 'online', reason),
      new Promise((resolve) => window.setTimeout(() => resolve(null), 1200))
    ]);
    context.onlineRecorded = Boolean(response && response.ok);
    if (context.onlineRecorded) context.lastSeenSignalAt = Date.now();
    schedulePresenceHeartbeat();
  }

  function sendPresenceExit(context, reason) {
    const endpoint = String(context.config.supabaseFunctionUrl || '').trim();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/functions\/v1\/[A-Za-z0-9_-]+$/i.test(endpoint)) return Promise.resolve(null);
    const jsonBody = JSON.stringify(presenceBody(context, 'offline', reason));
    // Beacon/simple POST skips a preflight which may be cancelled on LINE WebView close.
    try {
      if (navigator && typeof navigator.sendBeacon === 'function') {
        const beacon = new Blob([jsonBody], { type: 'text/plain;charset=UTF-8' });
        if (navigator.sendBeacon(endpoint, beacon)) return Promise.resolve(true);
      }
    } catch (_) {}
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      cache: 'no-store',
      keepalive: true,
      body: jsonBody
    }).catch(() => null);
  }

  async function stopPresence(reason = 'pagehide') {
    const context = presenceContext;
    if (!context || context.closed) return;
    clearPresenceHeartbeat();
    context.closed = true;
    await sendPresenceExit(context, reason);
  }

  function bookingNoticeElement() {
    const card = document.querySelector('.booking-card[aria-labelledby="bookingTitle"]');
    if (!card) return null;
    return [...card.children].find((node) => (
      node.classList?.contains('service-info')
      && node.getAttribute('role') === 'note'
    )) || null;
  }

  function renderBookingNotice(value) {
    const notice = bookingNoticeElement();
    if (!notice) return;
    const text = String(value ?? '').replace(/\r\n?/g, '\n');
    const visible = text.trim().length > 0;
    notice.classList.toggle('hidden', !visible);
    if (!visible) {
      notice.replaceChildren();
      return;
    }
    const label = document.createElement('strong');
    label.textContent = '預約說明：';
    const body = document.createElement('span');
    body.textContent = text;
    body.style.whiteSpace = 'pre-line';
    body.style.overflowWrap = 'anywhere';
    notice.replaceChildren(label, document.createTextNode(' '), body);
  }

  // Only the authorized member bootstrap may supply this merchant's public notice.
  // Never fall back to a global anonymous RPC: multi-merchant tenants may differ.
  function setBookingNotice(value) {
    renderBookingNotice(typeof value === 'string' ? value : '');
  }

  async function request(config, clientType, idToken, action, payload = {}, { onSlotBatch, signal } = {}) {
    const receiptAction = String(action || '').startsWith('user.booking.receipt.');
    const groupAction = String(action || '').startsWith('user.booking.group.');
    const cancellationAction = action === 'member.list' || action === 'member.request';
    const functionName = cancellationAction ? 'booking-cancellation-api' : groupAction
      ? (action === 'user.booking.group.slots' ? 'booking-group-slots-api' : 'booking-group-api')
      : receiptAction ? 'booking-receipt-api' : 'booking-api';
    const endpoint = `${String(config.supabaseUrl).replace(/\/$/, '')}/functions/v1/${functionName}`;
    const streaming = action === 'user.booking.group.slots' && typeof onSlotBatch === 'function' &&
      typeof TextDecoder === 'function' && typeof ReadableStream === 'function';
    const requestBody = { ...payload, ...(streaming ? {slotStream: 1} : {}),
      ...(config.pricePublishing === true ? {pricePublishing:true} : {}), action, clientType, idToken };
    const body = window.TestModeClient && typeof window.TestModeClient.payload === 'function'
      ? window.TestModeClient.payload(requestBody) : requestBody;
    const data = await postJson(endpoint, config, body, '預約服務', streaming ? {onSlotBatch, signal} : {});
    // The member API enforces quotes for versioned catalogs even when the
    // release profile omits the admin price-publishing UI flag. Keep the
    // capability on this booking session, including through history-only reads.
    if (clientType === 'member' && action === 'user.booking.bootstrap'
        && Array.isArray(data?.services) && data.services.some(service => service?.priceVersion)) {
      config.pricePublishing = true;
    }
    return data;
  }

  async function bookingBenefits(config, idToken, bookingId = '', bookingDate = '') {
    const body = {
      action: 'user.booking.benefits',
      clientType: 'booking',
      idToken,
      ...(bookingId ? { bookingId: String(bookingId) } : {}),
      ...(bookingDate ? { bookingDate: String(bookingDate) } : {}),
    };
    return postJson(String(config.supabaseFunctionUrl || '').trim(), config,
      window.TestModeClient?.payload ? window.TestModeClient.payload(body) : body, '可用活動與票券');
  }

  async function claimEventTicket(config, idToken, eventTicketId) {
    const endpoint = String(config.supabaseFunctionUrl || '').trim();
    if (!endpoint) throw clientError('CONFIG_INVALID', '票卷服務設定不完整。');
    const body = {
      action: 'user.booking.event-ticket.claim',
      clientType: 'booking',
      idToken,
      eventTicketId: String(eventTicketId || '').trim(),
    };
    return postJson(endpoint, config,
      window.TestModeClient?.payload ? window.TestModeClient.payload(body) : body,
      '票卷領取', { write: true });
  }

  // Reuse the booking session, timeout handling, and merchant-scoped request path.
  async function monthlyTierBenefits(config, idToken) {
    const endpoint = `${String(config.supabaseUrl).replace(/\/$/, '')}/functions/v1/member-profile-api`;
    const body = { action: 'user.member.monthly-tier-benefits', clientType: 'booking', idToken };
    const scopedBody = window.TestModeClient && typeof window.TestModeClient.payload === 'function'
      ? window.TestModeClient.payload(body) : body;
    return postJson(endpoint, config, scopedBody, '本月階級優惠');
  }
  async function memberProfile(config, idToken) {
    const endpoint = String(config.supabaseFunctionUrl || '').trim();
    if (!endpoint) throw clientError('CONFIG_INVALID', '會員資料服務設定不完整。');
    const requestBody = {
      action: 'user.member.bootstrap',
      clientType: 'member',
      idToken,
    };
    const data = await postJson(endpoint, config,
      window.TestModeClient && typeof window.TestModeClient.payload === 'function'
        ? window.TestModeClient.payload(requestBody)
        : requestBody,
      '會員資料服務');
    return data && data.profile && typeof data.profile === 'object' ? data.profile : {};
  }

  function requestScope(config) {
    return JSON.stringify([config.supabaseUrl, config.supabaseFunctionUrl, config.supabasePublishableKey,
      window.BusinessContext?.slug || config.business || '', window.BusinessContext?.generation || 0]);
  }

  // Extensions with multiple awaits must guard their whole public operation,
  // including enrichment that completes after the underlying fetch returned.
  function requestGuard(config, isWrite = false) {
    const startingSession = authenticatedSession;
    const scopeAtStart = requestScope(config);
    return () => {
      if (!idleAllowsRequest()) throw idleExpiredError();
      if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
      if (authenticatedSession !== startingSession || requestScope(config) !== scopeAtStart) {
        throw clientError(isWrite ? 'API_RESPONSE_UNCERTAIN' : 'REQUEST_SCOPE_CHANGED',
          isWrite ? '商家或登入狀態已變更，無法確認操作結果；請先重新整理確認，請勿重複送出。' : '商家或登入狀態已變更，請重新整理後再試。');
      }
    };
  }

  function postJson(endpoint, config, body, serviceLabel, options = {}) {
    if (body.clientType !== 'admin' && !idleAllowsRequest()) return Promise.reject(idleExpiredError());
    if (isTerminatingAccess) return Promise.reject(clientError('SESSION_REVOKED', '連線已結束，請重新登入。'));
    const project = String(config.supabaseUrl || '').replace(/\/$/, '');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(project)
      || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/functions\/v1\/[A-Za-z0-9_-]+$/i.test(endpoint)
      || !endpoint.toLowerCase().startsWith(project.toLowerCase() + '/functions/v1/')) {
      return Promise.reject(clientError('CONFIG_INVALID', '預約服務入口與平台設定不一致，請聯絡店家。'));
    }
    // Unknown actions are mutations until explicitly established as safe reads.
    options = { ...options, write: options.write === true ||
      (!SHARED_READ_ACTIONS.has(body.action) && !UNSHARED_READ_ACTIONS.has(body.action)) };
    if (options.write && body.clientType !== 'admin' && window.NativeBookingPractice?.active?.()) return Promise.reject(clientError('PRACTICE_ONLY', '教學期間不會送出真實資料。'));
    if (options.write) {
      pendingReads.clear();
      return sendJson(endpoint, config, body, serviceLabel, options).finally(() => pendingReads.clear());
    }
    // Progressive slot requests own their callback and cannot share a buffered promise.
    // BookingReceipts already shares a snapshot list within the active view.
    // Reopening must fetch current history and location policy even if an earlier read is pending.
    const snapshotHistory = body.action === 'user.booking.receipt.list' && body.receiptScope === 'snapshots';
    if (options.onSlotBatch || snapshotHistory || !SHARED_READ_ACTIONS.has(body.action)) {
      return sendJson(endpoint, config, body, serviceLabel, options);
    }
    // The serialized body includes the exact LINE/test identity and parameters.
    const key = JSON.stringify([endpoint, requestScope(config), body]);
    const existing = pendingReads.get(key);
    if (existing?.session === authenticatedSession) return existing.promise;
    const pending = sendJson(endpoint, config, body, serviceLabel, options).finally(() => {
      if (pendingReads.get(key)?.promise === pending) pendingReads.delete(key);
    });
    pendingReads.set(key, { session: authenticatedSession, promise: pending });
    return pending;
  }

  async function readSlotStream(response, assertScope, onBatch) {
    const reader = response.body?.getReader();
    const invalid = () => clientError('API_INVALID_RESPONSE', '部分預約時段未能載入，請再試一次。');
    if (!reader) throw invalid();
    const decoder = new TextDecoder('utf-8', {fatal: true});
    let buffer = '', summary = null;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        assertScope();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.length > 16384 || summary) throw invalid();
          let frame;
          try { frame = JSON.parse(line); } catch (_) { throw invalid(); }
          if (frame?.type === 'batch' && Array.isArray(frame.slots) && frame.slots.length <= 8 &&
              frame.slots.every(slot => slot && typeof slot.available === 'boolean' &&
                /^\d{2}:\d{2}$/.test(slot.startTime) && /^\d{2}:\d{2}$/.test(slot.endTime) &&
                typeof slot.startAt === 'string' && typeof slot.endAt === 'string')) {
            onBatch(frame.slots);
          } else if (frame?.type === 'done' && frame.data && Number.isFinite(frame.data.totalDurationMinutes)) {
            summary = frame.data;
          } else throw invalid();
        }
        if (buffer.length > 16384) throw invalid();
      }
      if (buffer || decoder.decode() || !summary) throw invalid();
      return {...summary, slots: []};
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function sendJson(endpoint, config, body, serviceLabel, options = {}) {
    if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
    const startingSession = authenticatedSession;
    const scopeAtStart = requestScope(config);
    const isWrite = options.write === true;
    const assertRequestScope = requestGuard(config, isWrite);
    const controller = new AbortController();
    const abortRead = () => controller.abort();
    if (options.signal?.aborted) abortRead();
    else options.signal?.addEventListener('abort', abortRead, {once: true});
    // timer-policy: deadline; reason=限制 HTTP 與串流讀取等待; cleanup=finally; test=booking-early-date-preview.spec.cjs
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'apikey': String(config.supabasePublishableKey),
        },
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify({...body,...(body.clientType!=='admin'?{portalIdle:body.portalIdle||idlePage?.marker(String(body.action||'').endsWith('.session.logout')?'end':'check')}: {})}),
      });
      assertRequestScope();
      if (response.ok && options.onSlotBatch && /^application\/x-ndjson(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
        return await readSlotStream(response, assertRequestScope, options.onSlotBatch);
      }
      let data;
      try { data = await response.json(); }
      catch {
        if (isWrite) throw clientError('API_RESPONSE_UNCERTAIN', '無法確認這次預約操作的回應；系統不會自動重送，請重新整理確認。');
        throw clientError('API_INVALID_RESPONSE', `${serviceLabel}回傳格式不正確。`);
      }
      assertRequestScope();
      const explicitFailure = data?.ok === false && typeof data.error?.code === 'string' && data.error.code.length > 0;
      if (!data || typeof data !== 'object' || Array.isArray(data)
        || (data.ok !== true && !explicitFailure) || (!response.ok && data.ok === true)
        || (data.ok === true && (data.error != null || (isWrite && (!data.data || typeof data.data !== 'object' || Array.isArray(data.data)))))) {
        throw clientError(isWrite ? 'API_RESPONSE_UNCERTAIN' : 'API_INVALID_RESPONSE',
          isWrite ? '無法確認這次預約操作的回應；系統不會自動重送，請重新整理確認。' : `${serviceLabel}回傳格式不正確。`);
      }
      if (explicitFailure) {
        const apiError = data && data.error || {};
        const apiErrorCode = String(apiError.code || 'API_ERROR');
        if (apiErrorCode === 'TENANT_NOT_STARTED' && response.status === 403 && body.clientType !== 'admin' &&
            startingSession && startingSession.idToken === body.idToken) window.BusinessContext?.suspendWindow?.(config);
        const error = clientError(apiErrorCode, String(apiError.message || `${serviceLabel}暫時無法完成操作。`), apiError.details || null);
        if (['SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REVOKED'].includes(apiErrorCode)) {
          const current = authenticatedSession;
          const currentScope = current && requestScope(current.config);
          if (!current ||
            (current === startingSession && current.idToken === body.idToken && currentScope === scopeAtStart)) {
            if(apiErrorCode.startsWith('PORTAL_IDLE_')){idlePage?.invalidate();terminateAccessSession('MEMBER_IDLE_EXPIRED');idlePage?.lock();}
            else terminateAccessSession(apiErrorCode, error.message);
          }
        }
        throw error;
      }
      if (isTerminatingAccess) throw clientError('SESSION_REVOKED', '連線已結束，請重新登入。');
      return data.data || {};
    } catch (error) {
      if (error?.code === 'API_RESPONSE_UNCERTAIN') throw error;
      if (isWrite && (error?.name === 'AbortError' || !error?.code)) {
        throw clientError('API_RESPONSE_UNCERTAIN', '無法確認這次預約操作是否已送達；系統不會自動重送，請重新整理確認。');
      }
      if (error?.name === 'AbortError') throw clientError('API_TIMEOUT', `${serviceLabel}回應逾時，請稍後再試。`);
      if (error?.code) throw error;
      throw clientError('NETWORK_ERROR', `${serviceLabel}目前無法連線，請檢查網路後再試。`);
    } finally {
      window.clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortRead);
    }
  }

  function subscribeRealtime(config, onUpdate, scope = 'member', onBenefitsUpdate = null) {
    if (typeof onUpdate !== 'function') return () => {};
    const targetScope = scope === 'admin' ? 'admin' : 'member';
    const subscriptionKey = JSON.stringify([config.supabaseUrl, config.supabasePublishableKey, targetScope, config.business || '']);
    const existing = realtimeSubscriptions.get(subscriptionKey);
    if (existing) return existing.unsubscribe;

    if (config.business && config.realtimeEnabled !== false) {
      let stopped=false,timer,pending=false,queued=false,revision,failures=0;
      const day=()=>Math.floor((Date.now()+8*3600000)/86400000);
      let dataDay=day(),resumed=false;
      let generation=0,pendingGeneration=0,refreshing=false,pageHidden=false;
      const paused=()=>pageHidden||!navigator.onLine||document.visibilityState==='hidden';
      const schedule=delay=>{if(stopped||paused())return;if(timer!==undefined)window.clearTimeout(timer);timer=window.setTimeout(()=>{timer=undefined;void probe();},delay);};
      const probe=async()=>{
        if(stopped||paused())return;if(pending){queued=true;return;}queued=false;pending=true;
        pendingGeneration=generation;
        const stale=()=>stopped||paused()||pendingGeneration!==generation;
        try{
          const session=getSession();if(!session?.idToken)throw Error('AUTH_REQUIRED');
          const current=await postJson(String(config.supabaseUrl).replace(/\/$/,'')+'/functions/v1/api',config,
            {action:targetScope==='admin'?'admin.sync.status':'user.booking.sync.status',clientType:targetScope==='admin'?'admin':'booking',idToken:session.idToken,business:config.business},'同步服務',{write:false});
          if(stale())return;
          if(typeof current.revision!=='string'||current.revision.length>120)throw Error('INVALID_SYNC_REVISION');
          if(targetScope==='member'&&window.BusinessContext?.awaitingStart)revision=undefined;
          if(revision!==current.revision||resumed||dataDay!==day()){
            if(targetScope==='member')await window.BusinessContext?.refresh?.(config);
            if(stale())return;
            refreshing=true;
            const updated=await onUpdate();if(stale())return;
            // A failed or superseded projection must not consume the revision.
            // Void callbacks remain successful; only an explicit false retries.
            if(updated===false)throw Error('BOOKING_SYNC_UPDATE_INCOMPLETE');
            if(typeof onBenefitsUpdate==='function')await onBenefitsUpdate({scope:'all',eventType:'business.reconcile'});
            if(stale())return;
            revision=current.revision;
            dataDay=day();resumed=false;
          }
          failures=0;
        }catch(error){
          if(!stale()&&error?.code==='FEATURE_DISABLED'&&targetScope==='member'){
            try{await window.BusinessContext?.refresh?.(config);}catch(_){}
          }
          if(!stale())failures++;
        }
        finally{pending=false;refreshing=false;if(!stopped&&!paused()){const delay=queued?0:Math.min(60000,30000*2**Math.min(failures,3));queued=false;schedule(delay);}}
      };
      const resume=()=>{
        if(stopped||paused())return;
        if(pending){if(pendingGeneration!==generation||refreshing)queued=true;}
        else schedule(0);
      };
      const suspend=()=>{resumed=true;generation++;if(pending)queued=true;if(timer!==undefined)window.clearTimeout(timer);timer=undefined;};
      const visibility=()=>{if(paused())suspend();else resume();};
      const pageHide=()=>{pageHidden=true;suspend();};
      const pageShow=()=>{pageHidden=false;resume();};
      document.addEventListener('visibilitychange',visibility);
      window.addEventListener('pagehide',pageHide);window.addEventListener('pageshow',pageShow);
      window.addEventListener('offline',suspend);window.addEventListener('online',resume);
      const unsubscribe=()=>{
        if(stopped)return;stopped=true;if(timer!==undefined)window.clearTimeout(timer);
        document.removeEventListener('visibilitychange',visibility);
        window.removeEventListener('pagehide',pageHide);window.removeEventListener('pageshow',pageShow);
        window.removeEventListener('offline',suspend);window.removeEventListener('online',resume);
        realtimeSubscriptions.delete(subscriptionKey);
      };
      realtimeSubscriptions.set(subscriptionKey,{unsubscribe});schedule(0);return unsubscribe;
    }

    let disposed = false;
    let channel = null;
    let client = null;
    let resyncPending = false;
    let resyncQueued = false;
    let lastResyncAt = 0;
    let subscribedOnce = false;
    let realtimeTimer = null;
    let loginCheckTimer = null;
    let pageHidden = false, channelGeneration = 0, removingChannel = null, channelConnected = false;
    let loginCheckPending = false;
    let loginCheckQueued = false;
    let queuedLoginInvalidation = false;
    let loginCheckGeneration = 0;
    let pendingLoginGeneration = 0;
    const validateCurrentLogin = (queueIfPending = true, allowHidden = false) => {
      if (disposed || pageHidden || (document.visibilityState === 'hidden' && !allowHidden) || targetScope === 'admin' || isTerminatingAccess) return;
      // A takeover event may arrive while a status request is in flight.
      // Never drop that invalidation just because the previous read was pending.
      if (loginCheckPending) {
        if (queueIfPending || pendingLoginGeneration !== loginCheckGeneration) loginCheckQueued = true;
        if (allowHidden) queuedLoginInvalidation = true;
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      // Test accounts have an independent revocation lifecycle.
      if (window.TestModeClient?.getSessionToken?.()) return;
      const session = getSession();
      if (!session?.idToken) return;
      loginCheckPending = true;
      pendingLoginGeneration = loginCheckGeneration;
      void postJson(String(config.supabaseUrl).replace(/\/$/, '') + '/functions/v1/api',
        config, { action:'user.booking.session.status',clientType:'booking',idToken:session.idToken },
        '登入狀態', { write:false }).catch(() => {}).finally(() => {
        loginCheckPending = false;
        if (loginCheckQueued && !disposed && !isTerminatingAccess) {
          const allowHidden = queuedLoginInvalidation;
          loginCheckQueued = false;
          queuedLoginInvalidation = false;
          validateCurrentLogin(true, allowHidden);
        }
      });
    };

    const backgroundResyncAllowed = () => {
      try {
        return Boolean(
          window.TestModeClient
          && typeof window.TestModeClient.getSessionToken === 'function'
          && window.TestModeClient.getSessionToken()
        );
      } catch (_) {
        return false;
      }
    };
    const shouldDeferResync = () => pageHidden || !navigator.onLine
      || (document.visibilityState === 'hidden' && !backgroundResyncAllowed());

    const clearScheduledResync = () => {
      if (realtimeTimer !== null) window.clearTimeout(realtimeTimer);
      realtimeTimer = null;
    };

    const schedule = (delayMs = 450) => {
      if (disposed) return;
      resyncQueued = true;
      if (shouldDeferResync()) return;
      if (resyncPending || realtimeTimer !== null) return;
      realtimeTimer = window.setTimeout(() => {
        realtimeTimer = null;
        runResync();
      }, Math.max(0, delayMs));
    };

    const runResync = () => {
      if (disposed) return;
      if (shouldDeferResync()) {
        resyncQueued = true;
        return;
      }
      if (resyncPending) {
        resyncQueued = true;
        return;
      }

      const now = Date.now();
      const waitMs = MIN_RESYNC_INTERVAL_MS - (now - lastResyncAt);
      if (waitMs > 0) {
        schedule(waitMs);
        return;
      }

      resyncQueued = false;
      lastResyncAt = now;
      resyncPending = true;
      Promise.resolve().then(() => { if (!disposed) return onUpdate(); }).catch(() => {}).finally(() => {
        resyncPending = false;
        if (resyncQueued) schedule(0);
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        connectChannel();
        validateCurrentLogin(false);
        schedule(0);
      } else loginCheckGeneration += 1;
    };
    const onPageShow = (event) => {
      pageHidden = false;
      connectChannel();
      if (event?.persisted) loginCheckGeneration += 1;
      validateCurrentLogin(false);
      schedule(0);
    };
    const onOnline = () => {
      connectChannel();
      validateCurrentLogin(false);
      schedule(0);
    };
    const suspendChannel = () => {
      loginCheckGeneration += 1;
      clearScheduledResync();
      disconnectChannel();
    };
    const onPageHide = () => { pageHidden = true; suspendChannel(); };
    function disconnectChannel(reconnect = true) {
      const previous = channel;
      channelConnected = false;
      channel = null; channelGeneration += 1;
      if (!previous || !client) return;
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
    // Check login independently. Only an unavailable/disconnected socket needs
    // periodic data recovery; healthy sockets use actual invalidation events.
    if (typeof window.setInterval === 'function') {
      loginCheckTimer = window.setInterval(() => {
        if (disposed || shouldDeferResync()) return;
        validateCurrentLogin(false);
        if (config.realtimeEnabled !== false && !channelConnected) schedule(0);
      }, 30000);
    }

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', suspendChannel);
    window.addEventListener('pagehide', onPageHide);

    function useLegacyRealtimeSdk(sdk) {
      if (disposed || typeof sdk?.createClient !== 'function') return;
      const clientKey = JSON.stringify([config.supabaseUrl, config.supabasePublishableKey]);
      if (!realtimeClient || realtimeClientKey !== clientKey) {
        realtimeClient = sdk.createClient(config.supabaseUrl, config.supabasePublishableKey, {
          auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
        });
        realtimeClientKey = clientKey;
      }

      client = realtimeClient;
      connectChannel();
    }
    if (!config.business && config.realtimeEnabled !== false) {
      if (typeof window.supabase?.createClient === 'function') useLegacyRealtimeSdk(window.supabase);
      else if (document.getElementById?.('booking-supabase-sdk')) {
        // Legacy subscribers can start with periodic protection; merchant scope
        // never asks for this library unless an upload is explicitly opened.
        void ensureBookingStorageSdk().then(useLegacyRealtimeSdk).catch(() => {});
      }
    }
    function connectChannel() {
      if (disposed || shouldDeferResync() || !client || channel) return;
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
      channel = client.channel(`booking-${targetScope}-sync-${++realtimeChannelSequence}`);
      channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'realtime_events' }, (payload) => {
          if (disposed || generation !== channelGeneration) return;
          const row = payload && payload.new && typeof payload.new === 'object' ? payload.new : {};
          const scope = String(row.scope || '');
          const eventType = String(row.event_type || '');
          if (disposed) return;
          if (targetScope !== 'admin' && (scope === 'all' || scope === targetScope) && eventType === 'member.login.replaced') {
            validateCurrentLogin(true, true);
          } else if (scope === 'all' || scope === targetScope) schedule();
          if (typeof onBenefitsUpdate === 'function' && ['all', 'member', 'points', 'event', 'calendar'].includes(scope)) {
            onBenefitsUpdate({ scope, eventType });
          }
        })
        .subscribe((status) => {
          if (disposed || generation !== channelGeneration) return;
          channelConnected = status === 'SUBSCRIBED';
          if (status !== 'SUBSCRIBED') {
            schedule(0);
            return;
          }
          validateCurrentLogin(false);
          if (subscribedOnce) {
            schedule(0);
            if (typeof onBenefitsUpdate === 'function') onBenefitsUpdate({ scope: 'reconnect', eventType: 'realtime.reconnected' });
          } else {
            subscribedOnce = true;
          }
        });
      } catch (_) {
        disconnectChannel(false);
        schedule(0);
      }
    }
    connectChannel();

    const unsubscribe = () => {
      if (disposed) return;
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', suspendChannel);
      window.removeEventListener('pagehide', onPageHide);
      clearScheduledResync();
      if (loginCheckTimer !== null) window.clearInterval(loginCheckTimer);
      realtimeSubscriptions.delete(subscriptionKey);
      disconnectChannel();
    };
    realtimeSubscriptions.set(subscriptionKey, { unsubscribe });
    return unsubscribe;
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
    window.location.href = url;
    return true;
  }

  function terminateAccessSession(code, message) {
    if (isTerminatingAccess) return;
    idleLocked = code === 'MEMBER_IDLE_EXPIRED';
    if (idleLocked) void stopPresence('logout');
    idlePage?.stop();
    isTerminatingAccess = true;
    pendingReads.clear();
    authenticatedSession = null;
    if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new window.CustomEvent('member:access-ended', { detail: { code } }));
    document.querySelectorAll?.('[role=dialog], #memberView, #pointsView, #eventView, #calendarView, #bookingView, #adminView').forEach(node => node.classList.add('hidden'));
    if (['SESSION_REPLACED', 'SESSION_REVOKED', 'MEMBER_REMOVED'].includes(code)) {
      try { window.localStorage.setItem(LOGIN_REGISTERED_KEY, 'replaced'); } catch (_) {}
    }
    for (const subscription of realtimeSubscriptions.values()) subscription.unsubscribe();
    clearPresenceHeartbeat();
    if (presenceContext) presenceContext.closed = true;
    presenceContext = null;
    if (window.TestModeClient && typeof window.TestModeClient.clearSession === 'function') {
      try { window.TestModeClient.clearSession(); } catch (_) {}
    }

    if (code === 'MEMBER_IDLE_EXPIRED') return;

    const notice = ['SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED'].includes(code)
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
      const session = getSession();
      authenticatedSession = null;
      if (session?.idToken) {
        try {
          await postJson(String(session.config.supabaseUrl).replace(/\/$/, '') + '/functions/v1/api',
            session.config, { action:'user.booking.session.logout',clientType:'booking',idToken:session.idToken,portalIdle:idleEnd },
            '登出', {write:true});
        } catch (_) {}
      }
      try { window.localStorage.removeItem(LOGIN_REGISTERED_KEY); window.localStorage.removeItem(LOGIN_BROWSER_KEY); } catch (_) {}
      await Promise.race([
        stopPresence('logout'),
        new Promise((resolve) => window.setTimeout(resolve, 1200))
      ]);
      if (window.TestModeClient && typeof window.TestModeClient.clearSession === 'function') window.TestModeClient.clearSession();
      if (window.liff && window.liff.isLoggedIn()) window.liff.logout();
    } catch (_) {}
    window.location.reload();
  }

  function showNotice(message, options = {}) {
    const modal = document.getElementById('bookingNoticeModal');
    const title = document.getElementById('bookingNoticeTitle');
    const text = document.getElementById('bookingNoticeMessage');
    const confirmButton = document.getElementById('confirmBookingNoticeButton');
    if (!modal || !title || !text || !confirmButton) {
      window.alert(String(message || ''));
      return false;
    }

    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    title.textContent = String(options.title || '提醒');
    text.textContent = String(message || '');
    modal.classList.remove('hidden');
    confirmButton.onclick = () => {
      modal.classList.add('hidden');
      confirmButton.onclick = null;
      if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    };
    confirmButton.focus();
    return true;
  }

  // Older cached pickers still call this public formatter. Current rows use item badges.
  function createServiceTypeReward(reward) {
    if (window.BusinessContext?.allows?.('points') === false) return null;
    const minutes = Number(reward?.minutesPerPoint || 0);
    const card = String(reward?.pointCardTitle || '').trim();
    if (!Number.isInteger(minutes) || minutes <= 0 || !card) return null;

    const rule = document.createElement('div');
    rule.className = 'service-type-reward';
    const part = (className, text) => {
      const entry = document.createElement('span');
      entry.className = className;
      if (text !== undefined) entry.textContent = text;
      return entry;
    };
    const primary = part('service-reward-primary');
    primary.append(part('service-reward-label', '集點方式'), part('service-reward-ratio', `${minutes} 分鐘 → 1 點`));
    const details = part('service-reward-details');
    details.append(part('service-reward-card', card), part('service-reward-condition', '只計本人完成的活動專屬技師服務'));
    rule.append(primary, details);
    return rule;
  }

  // A preview only: the booking completion transaction remains the authority.
  // Sum eligible minutes by service type before flooring, then merge cards.
  function bookingPointsPreview(items, rewards, eligible, bookingDate) {
    if (eligible !== true || window.BusinessContext?.allows?.('points') !== true) return [];
    const date = String(bookingDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const key = value => String(value || '').trim().toLowerCase();
    const minutesByType = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      const service = item?.service;
      const minutes = Number(service?.durationMinutes);
      const quantity = Number(item?.quantity);
      const type = key(service?.serviceType);
      if (!type || service?.countsTowardMembership !== true || service?.isActive === false ||
          service.serviceId === '00000000-0000-4000-8000-000000000010' ||
          !Number.isSafeInteger(minutes) || minutes <= 0 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2) continue;
      const subtotal = (minutesByType.get(type) || 0) + minutes * quantity;
      if (Number.isSafeInteger(subtotal)) minutesByType.set(type, subtotal);
    }
    const cards = new Map();
    for (const reward of Array.isArray(rewards) ? rewards : []) {
      if (reward?.rewardAvailable !== true) continue;
      const threshold = Number(reward.minutesPerPoint);
      const cardId = String(reward.pointCardId || '');
      const cardTitle = String(reward.pointCardTitle || '').trim();
      const expires = reward.rewardExpiresOn;
      if (!cardId || !cardTitle || !Number.isSafeInteger(threshold) || threshold <= 0 ||
          (expires !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(String(expires || '')) || date > expires))) continue;
      const points = Math.floor((minutesByType.get(key(reward.serviceType)) || 0) / threshold);
      if (points <= 0) continue;
      const total = (cards.get(cardId)?.points || 0) + points;
      if (Number.isSafeInteger(total)) cards.set(cardId,{pointCardId:cardId,pointCardTitle:cardTitle,points:total});
    }
    return [...cards.values()];
  }

  function createBookingItemReward(service, rewards, eligible, bookingDate) {
    const preview = bookingPointsPreview([{service,quantity:1}],rewards,eligible,bookingDate);
    if (!preview.length) return null;
    const badge = document.createElement('span');
    badge.className = 'booking-item-reward';
    badge.textContent = preview.map(card => `${card.pointCardTitle} +${card.points} 點`).join('・');
    return badge;
  }

  function formatDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    return match ? `${Number(match[1])}/${Number(match[2])}/${Number(match[3])}` : String(value || '—');
  }

  function addDays(date, days) {
    const parsed = new Date(`${date}T00:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + Number(days || 0));
    return parsed.toISOString().slice(0, 10);
  }

  function getSession() {
    // Presence can be closed while LINE is backgrounded; auth remains bound to
    // the claimed token until server revocation, even without a presence row.
    if (!authenticatedSession || isTerminatingAccess || !idleAllowsRequest()) return null;
    return { config: authenticatedSession.config, idToken: authenticatedSession.idToken };
  }

  window.BookingSystem = { loadConfig, initializeLine, signIn, completeSignIn, startPresence, startBookingPresence, claimBrowserSession, getSession, request, setBookingNotice, memberProfile, monthlyTierBenefits, bookingBenefits, claimEventTicket, sendMemberChatMessage, subscribeRealtime, openMemberJoin, logout, showNotice, createServiceTypeReward, createBookingItemReward, bookingPointsPreview, formatDate, addDays, clientError, requestGuard, ensureBookingStorageSdk, prepareIdleSignIn, showIdleRetry: () => idlePage?.lock() };
})();

