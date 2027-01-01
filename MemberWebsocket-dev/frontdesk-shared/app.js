(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  const validSlug = value => typeof value === 'string' && value.length >= 3 && value.length <= 40 && slug.test(value);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const liffPattern = /^\d{5,30}-[A-Za-z0-9_-]+$/;
  const reasonPattern = /^[a-z][a-z0-9_-]{0,90}$/;
  const loginMarker = 'shared_frontdesk_line_reauth';
  const loginStorage = 'shared_frontdesk_line_reauth';
  const portalStatus = byId('portalStatus'), refreshPortal = byId('refreshPortal'), applyButton = byId('applyButton');
  const storePicker = byId('storePicker'), bookingPanel = byId('bookingPanel'), bookingList = byId('bookingList');
  const reviewDialog = byId('reviewDialog');
  const notificationPanel = byId('notificationPanel'), notificationStatus = byId('notificationStatus');
  const verifyNotificationButton = byId('verifyNotification'), notificationOaLink = byId('notificationOaLink');
  const pagination = byId('bookingPagination'), previousBookings = byId('previousBookings'), nextBookings = byId('nextBookings');
  const portalStates = {
    new: ['尚未申請', '確認 LINE 身分後會自動送審。總管理員核准、開放指定商家且該商家同意後，才可使用。'],
    pending: ['待審核', '申請已送出，請等待總管理員審核。'],
    approved: ['已核准', '僅顯示已授權的商家。每家商家的通知、確認與拒絕權限互相獨立。'],
    rejected: ['未通過', '請聯絡總管理員確認資格。'],
    suspended: ['已停用', '目前無法查看商家資料，請聯絡總管理員。'],
  };
  const params = new URLSearchParams(location.search);
  const nested = (params.get('liff.state') || '').split('?').at(-1) || '';
  const directBusiness = params.get('business'), nestedBusiness = new URLSearchParams(nested).get('business');
  const preferredBusiness = directBusiness && nestedBusiness && directBusiness !== nestedBusiness ? '' :
    validSlug(directBusiness || nestedBusiness || '') ? directBusiness || nestedBusiness : '';

  let config, endpoint, idToken = '', staff = null;
  let idleSession = null, idleAlarm = null, idleTouch = null, idleExpired = false;
  let idleVersion=1,idleWasHidden=false,idleWasBlurred=false,idleReturnPending=false,cacheReturn=null,lastIdleTouchAt=-Infinity,routedBusiness=null,routedSelecting=false,routedQueued=null,idleReopenSelection='';
  let idleMessage = '櫃檯已閒置 30 分鐘，請重新登入。';
  let portalEpoch = 0, accessDenialEpoch = 0, reentryGeneration = 0, portalBusy = false, portalSignal = new AbortController();
  let stores = new Map(), scope = null, resumeSelection = '';
  let technicianWorkspace=false,rosters=[],rosterEpoch=0;
  // A second reconnect may interrupt either bootstrap or the roster read.
  let restoringView=null;
  const merchantNav=byId('sharedMerchantTabs');
  const clearWorkspaceTabs=()=>window.FrontdeskTechnicianTabs?.clear(merchantNav,techNav);
  const techNav=byId('sharedTechnicianTabs'),statusTabs=byId('sharedStatusTabs');
  // Pending writes survive switching merchants so a lost response never causes
  // a replay with a new request ID or a different decision.
  const pending = new Map();

  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = String(text);
    return element;
  };
  function message(surface, text, isError = false) {
    surface.textContent = text;
    surface.dataset.kind = isError ? 'error' : '';
  }
  const asError = (text, options = {}) => Object.assign(new Error(text), options);
  const canRead = store => store?.canConfirm === true || store?.canReject === true;
  const mayWrite = (store, status) => status === 'confirmed' ? store?.canConfirm === true :
    status === 'rejected' && store?.canReject === true;
  const current = active => active != null && scope === active && !active.controller.signal.aborted;
  const alertKey = store => JSON.stringify([store.business, store.canConfirm, store.canReject, !canRead(store)]);
  const tabAlert = window.FrontdeskTabAlertConnection?.mount({
    document, status: byId('frontdeskTabAlert'),
    open(key, signal) {
      const idle = idleSession?.payload({interactive:false});
      if (!idToken || !idle || idle.operation !== 'check') throw asError(idleMessage, {status:401,
        code:idToken&&idleSession&&!idle?'FRONTDESK_IDLE_EXPIRED':'FRONTDESK_AUTH_INVALID'});
      const [business,,,accessOnly] = JSON.parse(key);
      return fetch(endpoint, {method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
        signal:AbortSignal.any([signal,AbortSignal.timeout(105000)]),
        headers:{'Content-Type':'application/json',apikey:String(config.supabasePublishableKey)},
        body:JSON.stringify({action:'shared-frontdesk.sync.status',business,idToken,...(idleVersion===2?{portalIdle:idle}:{frontdeskIdle:idle}),alertSnapshot:{listen:true,...(accessOnly?{accessOnly:true}:{})}})});
    },
    onDenied(key, status, code) {
      const expired=['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED'].includes(code)||(status===401&&idleSession&&!idleSession.remainingMs());
      const error = asError(expired?idleMessage:status===401?'櫃檯登入已失效，請重新登入。':'目前沒有此商家的預約權限。',
        {status,...(expired?{code:'FRONTDESK_IDLE_EXPIRED'}:{})});
      if(expired){accessDenialEpoch++;handlePortalError(error);return;}
      if(scope&&alertKey(scope.store)===key)void reconcileAlertDenial(scope,error);
      else if(status===401){accessDenialEpoch++;handlePortalError(error);}
      else accessDenialEpoch++;
    },
  });
  const recordKey = (active, id) => active.store.business + ':' + id;

  async function loadConfig() {
    try {
      const response = await fetch('../config/config.json', {
        cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error',
      });
      if (!response.ok) throw Error();
      const json = await response.json();
      const candidate = new URL(json.supabaseFunctionUrl);
      const project = new URL(json.supabaseUrl);
      if (candidate.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(candidate.hostname) ||
          candidate.origin !== project.origin || candidate.username || candidate.password ||
          candidate.search || candidate.hash || candidate.pathname !== '/functions/v1/api' ||
          typeof json.supabasePublishableKey !== 'string' || !json.supabasePublishableKey)
        throw Error();
      candidate.pathname = '/functions/v1/frontdesk-shared-api';
      return { config: json, endpoint: candidate.href };
    } catch {
      throw asError('無法載入共用櫃檯入口設定，請重新開啟櫃檯頁面。');
    }
  }

  function beginLineLogin(sdk, liffId, requestedBusiness) {
    // Only carry the selected slug to the original path. On callback the
    // normal verifier and fresh staff grants still control all access.
    const business=validSlug(requestedBusiness)?requestedBusiness:preferredBusiness;
    const target = new URL(location.href);
    target.hash = '';
    target.search = '';
    if (business) target.searchParams.set('business', business);
    let nonce;
    try {
      nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
        byte.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(loginStorage, JSON.stringify({
        nonce, business, liffId, pathname: target.pathname, issued: Date.now(),
      }));
    } catch {
      throw asError('此瀏覽器不提供安全的工作階段儲存，請改從 LINE 開啟共用櫃檯入口。', { denied: true });
    }
    target.searchParams.set(loginMarker, nonce);
    sdk.login({ redirectUri: target.href });
  }

  function verifyCallback(liffId) {
    const current = new URL(location.href);
    const nonce = current.searchParams.get(loginMarker);
    if (nonce === null) return false;
    current.searchParams.delete(loginMarker);
    history.replaceState(null, '', current.pathname + current.search);
    try {
      const record = JSON.parse(sessionStorage.getItem(loginStorage) || 'null');
      sessionStorage.removeItem(loginStorage);
      const age = Date.now() - Number(record?.issued);
      if (/^[a-f0-9]{32}$/.test(nonce) && record?.nonce === nonce && record.business === preferredBusiness &&
          record.liffId === liffId && record.pathname === current.pathname && Number.isFinite(age) &&
          age >= 0 && age <= 300000) return true;
    } catch {}
    throw asError('無法確認這次 LINE 登入，請重新從商家入口開啟。', { denied: true });
  }

  async function signIn(liffId, stillCurrent, requestedBusiness) {
    const sdk = window.liff;
    if (!sdk?.init) throw asError('LINE 登入元件未載入，請重新開啟商家共用櫃檯入口。');
    try { await sdk.init({ liffId }); }
    catch { throw asError('無法啟動此商家的 LINE 登入，請重新開啟共用櫃檯入口。'); }
    if (!stillCurrent()) return '';
    const restored = idleSession?.restore(), inClient = sdk.isInClient();
    let callback = false;
    if (idleVersion!==2&&inClient && restored === 'expired')
      throw asError(idleMessage + ' 請重新從 LINE 開啟入口。', {status:401,code:'FRONTDESK_IDLE_EXPIRED'});
    if (!inClient) {
      if (!(callback = verifyCallback(liffId)) && !(restored === 'ready' && sdk.isLoggedIn())) {
        if (sdk.isLoggedIn()) {
          sdk.logout();
          if (sdk.isLoggedIn())
            throw asError('無法清除上次 LINE 登入。請重新從商家 LINE 官方帳號開啟。', { denied: true });
        }
        beginLineLogin(sdk, liffId, requestedBusiness);
        return '';
      }
    }
    const token = sdk.isLoggedIn() ? sdk.getIDToken() : null;
    if (typeof token !== 'string' || !token.trim())
      throw asError('LINE 登入尚未完成，請重新開啟商家共用櫃檯入口。', { denied: true });
    if (idleSession && (callback || (inClient && (idleVersion===2?restored!=='ready':restored==='missing')))) idleSession.begin();
    return token;
  }

  async function request(action, { active = null, details = {}, write = false, workspaceStore = null, interactive = false, selectIdle=false } = {}) {
    const body = { ...details, action };
    const session = idleSession,startedAt=Date.now();
    let idle = null;
    if (action !== 'shared-frontdesk.public') {
      if (!idToken) throw asError('請先使用 LINE 登入。', { status: 401 });
      body.idToken = idToken;
      if (session) {
        idle = session.payload({interactive,select:selectIdle});
        if (!idle) throw asError(idleMessage,{status:401,code:'FRONTDESK_IDLE_EXPIRED'});
        if(idleVersion===2)body.portalIdle=idle;else body.frontdeskIdle=idle;
      }
    }
    if (active) {
      const notification = action === 'shared-frontdesk.notifications.verify';
      if (!current(active) || (notification ? active.store.canNotify !== true : !canRead(active.store)))
        throw asError(notification ? '目前沒有此商家的通知權限。' : '目前沒有此商家的預約權限。', { status: 403 });
      body.business = active.store.business;
    } else if(workspaceStore&&action==='shared-frontdesk.booking.technicians'&&canRead(stores.get(workspaceStore))){
      body.business=workspaceStore;
    }
    const controller = new AbortController();
    const signals = [portalSignal.signal, AbortSignal.timeout(15000), ...(active ? [active.controller.signal] : [])];
    const abort = event => controller.abort(event.target.reason);
    for (const signal of signals) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', abort, { once: true });
    }
    try {
      let response, payload;
      try {
        response = await fetch(endpoint, {
          method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
          headers: { 'Content-Type': 'application/json', apikey: String(config.supabasePublishableKey) },
          body: JSON.stringify(body), signal: controller.signal,
        });
        try { payload = await response.json(); } catch { if (response.ok) throw Error(); }
      } catch {
        throw asError(write ? '暫時無法確認結果，請重試相同操作。' : '暫時無法連線，請重新整理。', { uncertain: write });
      }
      if (!response.ok || payload?.ok !== true)
        throw asError(String(payload?.error?.message || '操作尚未完成。'), {
          status: response.status, code: String(payload?.error?.code || ''),
          uncertain: write && (response.status >= 500 || response.ok),
          ...(action === 'shared-frontdesk.notifications.verify' ? { oaId: payload?.error?.details?.oaId } : {}),
        });
      if (idle && session === idleSession) { session.acknowledge(idle.operation,payload.data?.portalIdleState,startedAt); armFrontdeskIdle(); }
      return payload.data;
    } finally {
      for (const signal of signals) signal.removeEventListener('abort', abort);
    }
  }

  function closeReview() {
    if (reviewDialog.open) reviewDialog.close();
    reviewDialog.replaceChildren();
  }

  function setNotificationOa(oaId) {
    const valid = typeof oaId === 'string' && /^@[A-Za-z0-9._-]{3,40}$/.test(oaId);
    notificationOaLink.hidden = !valid;
    if (valid) notificationOaLink.href = 'https://line.me/R/ti/p/' + encodeURIComponent(oaId);
    else notificationOaLink.removeAttribute('href');
  }

  async function verifyNotifications(active) {
    if (!current(active) || active.store.canNotify !== true || active.verifyingNotification) return;
    active.verifyingNotification = true;
    verifyNotificationButton.disabled = true;
    message(notificationStatus, '正在確認 ' + active.store.name + ' 的 LINE 通知身分…');
    try {
      const result = await request('shared-frontdesk.notifications.verify', { active, write: true });
      if (!current(active)) return;
      if (result?.oaId) setNotificationOa(result.oaId);
      if (result?.verified !== true) throw asError(typeof result?.message === 'string' && result.message ?
        result.message.slice(0, 300) : '尚未能確認通知身分，請加入官方帳號後再試。');
      message(notificationStatus, '已驗證 ' + active.store.name + ' 的 LINE 通知接收身分。');
    } catch (error) {
      if (!current(active)) return;
      if (error.status === 401 || error.status === 403) handleScopeError(error, active, notificationStatus);
      else {
        if (error.oaId) setNotificationOa(error.oaId);
        message(notificationStatus, error.uncertain ? '尚未確認通知驗證結果，請稍後重新驗證。' :
          error.message || '目前無法驗證通知。', true);
      }
    } finally {
      if (current(active)) {
        active.verifyingNotification = false;
        verifyNotificationButton.disabled = false;
      }
    }
  }

  function clearScope(keepAlert = false) {
    restoringView=null;
    if (!keepAlert) tabAlert?.clear();
    closeSharedBookingEditor(true);
    scope?.controller.abort();
    scope = null;
    closeReview();
    bookingPanel.hidden = true;
    bookingList.replaceChildren();
    pagination.hidden = true;
    previousBookings.disabled = true;
    nextBookings.disabled = true;
    byId('bookingStatus').textContent = '';
    byId('refreshBookings').disabled = false;
    byId('storePermissions').hidden = true;
    byId('storePermissions').textContent = '';
    notificationPanel.hidden = true;
    message(notificationStatus, '');
    verifyNotificationButton.disabled = false;
    setNotificationOa(null);
  }

  function clearPortal(keepAlert = false) {
    clearScope(keepAlert);
    staff = null;
    stores = new Map();rosters=[];rosterEpoch++;
    clearWorkspaceTabs();
    storePicker.replaceChildren();
    byId('staffPanel').hidden = true;
    byId('staffName').textContent = '';
    byId('staffBadge').textContent = '';
    byId('storesPanel').hidden = true;
    applyButton.hidden = true;
  }

  function handlePortalError(error) {
    if (error.status === 401 || error.status === 403 || error.denied) {
      stopIdleAlarm();
      if(['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED'].includes(error.code)){
        idleExpired=true;
        ++portalEpoch;
        portalSignal.abort();
        portalBusy=false;
        refreshPortal.disabled=false;
        refreshPortal.textContent='重新登入';
        if(idleVersion===2){idleReopenSelection=scope?.store.business||routedBusiness||'';refreshPortal.hidden=true;idleWasHidden=document.hidden;try{if(window.liff?.isInClient?.()===false&&window.liff.isLoggedIn())window.liff.logout();}catch{}};
      }
      idleSession?.invalidate();
      idToken = '';
      pending.clear();
      clearPortal();
    }
    message(portalStatus, error.message || '暫時無法確認共用櫃檯權限。', true);
  }

  function handleAccessReadError(error, business) {
    const transient = error.status >= 500 || error.status === 408 || error.status === 429 ||
      (!error.status && error.uncertain === false);
    if (business && idToken && !error.denied && transient) {
      // Keep the requested store even on first entry. The next bootstrap and
      // roster must still authorize every selection before any queue is read.
      if (restoringView?.business !== business) restoringView = { business };
      message(portalStatus, error.message + ' 請按「重新整理權限」再試。', true);
      return;
    }
    restoringView = null;
    handlePortalError(error);
  }

  function normalizeStores(input) {
    const result = new Map(), duplicates = new Set();
    for (const raw of Array.isArray(input) ? input : []) {
      if (!raw || typeof raw.business !== 'string' || !validSlug(raw.business) || duplicates.has(raw.business)) continue;
      if (result.has(raw.business)) {
        result.delete(raw.business); duplicates.add(raw.business); continue;
      }
      const store = {
        business: raw.business, name: String(raw.name || raw.business).slice(0, 120),
        canConfirm: raw.canConfirm === true, canReject: raw.canReject === true, canNotify: raw.canNotify === true,
        oaId: typeof raw.oaId === 'string' ? raw.oaId : '',
      };
      if (store.canConfirm || store.canReject || store.canNotify) result.set(store.business, store);
    }
    return result;
  }

  function renderPortal(data, selection = '', preference = null) {
    const status = data?.staff === null ? 'new' : data?.staff?.status;
    if (!Object.hasOwn(portalStates, status)) {
      clearPortal();
      throw asError('目前無法確認共用櫃檯資格，請重新整理。');
    }
    const [label, help] = portalStates[status];
    staff = data.staff;
    if (status !== 'approved') {
      tabAlert?.clear();
      byId('staffDisclosure').open = true;
    }
    byId('staffPanel').hidden = false;
    byId('staffBadge').textContent = label;
    byId('staffBadge').dataset.status = status;
    byId('staffHelp').textContent = help;
    byId('staffName').textContent = data.staff?.displayName || '';
    byId('staffName').hidden = !data.staff?.displayName;
    applyButton.hidden = status !== 'new';
    applyButton.disabled = false;
    technicianWorkspace=data.technicianWorkspace===true;
    stores = status === 'approved' ? normalizeStores(data.stores) : new Map();
    if(status!=='approved'){rosterEpoch++;rosters=[];clearWorkspaceTabs();}
    const selectedStore=stores.get(selection);
    const preferred=preference&&preference.business===selection&&selectedStore&&canRead(selectedStore)&&
      preference.canConfirm===selectedStore.canConfirm&&preference.canReject===selectedStore.canReject&&
      preference.canNotify===selectedStore.canNotify&&preference.technicianWorkspace===technicianWorkspace
      ? preference : null;
    restoringView=preferred;
    const first = node('option', '請選擇一家商家');
    first.value = '';
    storePicker.replaceChildren(first);
    for (const store of stores.values()) {
      if(technicianWorkspace&&!store.canNotify)continue;
      const option = node('option', store.name);
      option.value = store.business;
      storePicker.appendChild(option);
    }
    byId('storesPanel').hidden = status !== 'approved'||(technicianWorkspace&&stores.size>0&&![...stores.values()].some(x=>x.canNotify));
    byId('storesHeading').textContent=technicianWorkspace?'LINE 通知驗證':'選擇要處理的商家';
    byId('storePickerCaption').textContent=technicianWorkspace?'通知驗證商家':'商家';
    byId('storeHelp').textContent = stores.size ? (technicianWorkspace?'預約工作請從上方商家與技師分頁開啟。':'切換商家時會先清除上一家商家的資料。') :
      '目前沒有可使用的商家。請確認總管理員已授權此商家，且該商家已開啟共用櫃檯。';
    storePicker.disabled = stores.size === 0;
    // Grants, never a link or locally cached merchant, determine usable stores.
    if(technicianWorkspace){
      const selected=stores.get(selection);
      if(selected?.canNotify&&!canRead(selected)){
        storePicker.value=selection;
        selectStore(selection);
      }
      void loadTechnicianNav(selection,preferred);return;
    }
    clearWorkspaceTabs();
    if (stores.has(selection)) {
      storePicker.value = selection;
      selectStore(selection,null,preferred?.view);
    } else {
      tabAlert?.clear();
      if (selection) message(portalStatus, '這家商家目前沒有授權，請改選已開放的商家。', true);
    }
  }

  function currentViewPreference(selection){
    return current(scope)&&!scope.writes.size&&canRead(scope.store)&&
      staff?.status==='approved'&&scope.store.business===selection?{
        business:selection,technicianWorkspace,technicianId:scope.tech?.technicianId,view:scope.bookingView,
        canConfirm:scope.store.canConfirm,canReject:scope.store.canReject,canNotify:scope.store.canNotify,
        staffId:staff.id,staffName:staff.displayName,
      }:null;
  }

  async function loadTechnicianNav(selection=scope?.store.business||'',preferred=null){
    const generation=++rosterEpoch;
    const token=idToken;
    const permitted=[...stores.values()].filter(canRead);
    const all=await Promise.allSettled(permitted.map(store=>request('shared-frontdesk.booking.technicians',{workspaceStore:store.business})));
    if(generation!==rosterEpoch||token!==idToken||staff?.status!=='approved')return;
    // A 401 invalidates this session across stores. A 403 is store-specific.
    const unauthorized=all.find(result=>result.status==='rejected'&&result.reason?.status===401);
    if(unauthorized){
      handlePortalError(unauthorized.reason);
      return;
    }
    rosters=all.filter(x=>x.status==='fulfilled').map(x=>x.value).filter(r=>canRead(stores.get(r?.business)));
    if(selection&&!stores.has(selection))message(portalStatus,'這家商家目前沒有授權，請改選已開放的技師。',true);
    const selectedRoster=rosters.find(r=>r.business===selection);
    if(!selectedRoster&&canRead(stores.get(selection))&&(!scope||scope.store.business===selection)){
      // A failed read is not a request to open a different merchant, even when
      // no prior preference exists (first visit or a change of permission).
      const reason=all[permitted.findIndex(store=>store.business===selection)]?.reason;
      const denied=reason?.denied||reason?.status===403;
      const retry=denied?null:(currentViewPreference(selection)||preferred||{business:selection});
      clearScope();
      restoringView=retry;
      message(portalStatus,'無法讀取這家商家的技師，請按「重新整理權限」再試。',true);
      paintTechnicians();
      return;
    }
    const list=selectedRoster||rosters[0];
    if(scope?.tech&&!rosters.some(x=>x.business===scope.store.business&&x.technicians?.some(t=>t.technicianId===scope.tech.technicianId)))clearScope();
    // A remembered choice is not a grant. Resolve it against this store's new roster.
    const restored=preferred&&list?.business===preferred.business&&
      list.technicians?.find(row=>row.technicianId===preferred.technicianId);
    const tech=list?.technicians?.find(x=>scope?.tech&&x.technicianId===scope.tech.technicianId&&scope.store.business===list.business)||restored||
     window.FrontdeskTechnicianTabs.ordered(list)[0];
    if(preferred&&!restored){
      restoringView=null;
      message(portalStatus,tech?'原技師已不在名單，已改選目前可用的技師。':'目前沒有可選的技師，請重新整理權限。',true);
    }
    const watchingNotifyOnly=scope?.store.canNotify===true&&!canRead(scope.store);
    if(tech&&!scope?.tech&&!watchingNotifyOnly)selectStore(list.business,
      {...tech,business:list.business,key:window.FrontdeskTechnicianTabs.key(list.business,tech.technicianId)},
      restored?preferred.view:undefined);
    if(!scope?.tech&&!watchingNotifyOnly)tabAlert?.clear();
    paintTechnicians();
  }
  function paintTechnicians(){
    if(!technicianWorkspace||!techNav)return;
    window.FrontdeskTechnicianTabs.render(techNav,rosters,{
     merchantHost:merchantNav,home:preferredBusiness,activeBusiness:scope?.store.business,selected:scope?.tech?.key,
     onStore:store=>{
      if(scope?.writes.size||editing||reviewDialog.open||store.business===scope?.store.business)return;
      const first=window.FrontdeskTechnicianTabs.ordered(store)[0];
      if(!first)return;
      selectStore(store.business,{...first,business:store.business,key:window.FrontdeskTechnicianTabs.key(store.business,first.technicianId)});
      paintTechnicians();
     },
     onSelect:entry=>{
      if(scope?.writes.size||editing||reviewDialog.open)return;
      if(entry.key===scope?.tech?.key)return;
      selectStore(entry.business,entry);
      paintTechnicians();
      techNav.querySelector('[data-technician-key="'+entry.key+'"]')?.focus({preventScroll:true});
     },
    });
  }

  function selectStore(business,tech=null,preferredView) {
    if(idleVersion===2&&routedBusiness!==(business||null)){
      if(routedSelecting){routedQueued={business,tech};return;}
      if(business&&(!stores.has(business)||staff?.status!=='approved'))return;
      const marker=portalEpoch,token=idToken;
      routedSelecting=true;clearScope();
      void Promise.resolve(idleTouch).then(()=>{if(marker!==portalEpoch||token!==idToken)return null;return request('shared-frontdesk.idle',{details:business?{business}:{},selectIdle:true});}).then(result=>{
        if(!result)return;
        if(marker!==portalEpoch||token!==idToken)return;
        routedBusiness=business||null;
        if(!routedQueued)openSelectedStore(business,tech);
      }).catch(error=>{if(marker===portalEpoch&&token===idToken)handlePortalError(error);}).finally(()=>{
        if(marker!==portalEpoch)return;routedSelecting=false;
        const next=routedQueued;routedQueued=null;if(next&&idToken)selectStore(next.business,next.tech);
      });
      return;
    }
    openSelectedStore(business,tech,preferredView);
  }
  function openSelectedStore(business,tech=null,preferredView) {
    const store = stores.get(business);
    const approved = !!store && staff?.status === 'approved';
    const eligible = approved && canRead(store) && (!technicianWorkspace || !!tech);
    clearScope(eligible);
    if (!approved) return;
    const permissions = [
      store.canConfirm && '可確認預約', store.canReject && '可拒絕預約', store.canNotify && '接收預約通知',
    ].filter(Boolean);
    const scopeNote = byId('storePermissions');
    scopeNote.hidden = false;
    scopeNote.textContent = store.name + '：' + permissions.join('、') +
      (canRead(store) ? '。' : '，不開放查看或處理預約。');
    const supported=tech?['new','modification','confirmed']:['pending','confirmed'];
    const bookingView=supported.includes(preferredView)?preferredView:
      tech?window.FrontdeskTechnicianTabs.firstView(tech):'pending';
    const active = { store, controller: new AbortController(), readSeq: 0,
      rejectionSettings: {}, conflictCadence: null, writes: new Set(), verifyingNotification: false,
      tech,bookingView, page: { index: 0, cursors: [null], next: null, loading: false } };
    scope = active;
    if (store.canNotify) {
      notificationPanel.hidden = false;
      setNotificationOa(store.oaId);
    }
    if ((eligible||(!canRead(store)&&store.canNotify))&&idleSession?.payload({interactive:false})?.operation==='check')
      tabAlert?.setScope(alertKey(store));
    else tabAlert?.clear();
    if (!eligible) return;
    bookingPanel.hidden = false;
    if(statusTabs)statusTabs.hidden=!technicianWorkspace;
    byId('sharedLegacyView').hidden=technicianWorkspace;
    paintBookingStatus(active);
    byId('sharedBookingView').value = active.bookingView==='confirmed'?'confirmed':'pending';
    byId('bookingHeading').textContent = tech ? store.name+'｜'+tech.name : store.name+'｜待處理預約';
    void loadBookings(active);
    paintTechnicians();
  }

  function sameApprovedScope(active, data) {
    if (!current(active) || staff?.status !== 'approved' || data?.staff?.status !== 'approved' ||
        staff.displayName !== data.staff.displayName ||
        technicianWorkspace !== (data.technicianWorkspace === true)) return false;
    const incoming = normalizeStores(data.stores);
    if (incoming.size !== stores.size) return false;
    return [...stores].every(([business, old]) => {
      const next = incoming.get(business);
      return next && old.name === next.name && old.oaId === next.oaId &&
        old.canConfirm === next.canConfirm && old.canReject === next.canReject && old.canNotify === next.canNotify;
    });
  }

  async function refreshAccess({ selection = scope?.store.business || storePicker.value || '', preserveStatus = false,
    preserveActiveDraft = false, reviewBusiness = selection } = {}) {
    if (portalBusy) return;
    if (!idToken) { await start(); return; }
    const marker = portalEpoch, denialMarker = accessDenialEpoch, readGeneration = reentryGeneration;
    const draftScope = preserveActiveDraft && (editing || reviewDialog.open) ? scope : null;
    // Keep only the selection while clearing the old queue. Never carry rows,
    // cursors, pending writes or drafts across an access check.
    if(!selection&&!scope&&restoringView&&!preserveStatus){
      selection=restoringView.business;
      if(!reviewBusiness)reviewBusiness=selection;
    }
    const interrupted=!scope&&restoringView?.business===selection?restoringView:null;
    const preference=draftScope?null:(currentViewPreference(selection)||interrupted);
    const token=idToken;
    let recheckAfterDenial = false;
    portalBusy = true;
    refreshPortal.disabled = true;
    if (!draftScope) {
      clearPortal(true);
      restoringView=preference;
    }
    if (!preserveStatus) message(portalStatus, '正在確認共用櫃檯資格及商家權限…');
    try {
      const data = await reviewEntry(reviewBusiness);
      if (marker !== portalEpoch) return;
      // An authorization denial from the active operation is stronger than
      // any bootstrap response that was already in flight.
      if (denialMarker !== accessDenialEpoch) { recheckAfterDenial = Boolean(idToken); return; }
      // A successful reply started before a disconnect is not a current grant.
      if(readGeneration!==reentryGeneration)return;
      if (!preserveStatus) message(portalStatus, '已更新共用櫃檯資格與商家權限。');
      // An authenticated, identical grant set needs no DOM or queue rebuild.
      // When grants differ or cannot be verified, discard the old scope.
      const latestScope = scope;
      if (draftScope && (latestScope !== draftScope || editing || reviewDialog.open) &&
          sameApprovedScope(latestScope, data)) return;
      // A selected shop can change before bootstrap returns. Apply the
      // refreshed grants to the latest selection, never restore the old one.
      const currentSelection = draftScope ? latestScope?.store.business || storePicker.value || '' : selection;
      if (draftScope) clearPortal(true);
      // Never navigate away from a newer merchant selected during the read.
      if((!currentSelection||currentSelection===reviewBusiness)&&data?.pendingRedirectUrl){
        clearPortal();
        if(redirectToReviewDestination(data))return;
      }
      const sameStaff=token===idToken&&data?.staff?.status==='approved'&&
        preference?.staffId===data.staff.id&&preference?.staffName===data.staff.displayName;
      renderPortal(data,currentSelection,sameStaff?preference:null);
    } catch (error) {
      if (marker === portalEpoch&&(readGeneration===reentryGeneration||error.status===401||error.status===403)) {
        const retryBusiness = draftScope ? scope?.store.business : selection;
        if (draftScope) clearPortal();
        else tabAlert?.clear();
        handleAccessReadError(error, token === idToken && denialMarker === accessDenialEpoch ? retryBusiness : '');
      }
    } finally {
      if (marker === portalEpoch) {
        portalBusy = false;
        refreshPortal.disabled = false;
        if (recheckAfterDenial) void refreshAccess({ selection: '', preserveStatus: true });
        else if(readGeneration!==reentryGeneration&&idToken){
          resumeSelection=scope?.store.business||storePicker.value||selection;
          reconcileForeground();
        }
      }
    }
  }

  function reviewEntry(business) {
    return request('shared-frontdesk.bootstrap',{details:business?{reviewBusiness:business}:{}});
  }

  function redirectToReviewDestination(data) {
    const value=data?.pendingRedirectUrl;
    if(typeof value!=='string'||value.length>2048||!/^https:\/\//i.test(value)||/[\s\\]/u.test(value))return false;
    try{
      const url=new URL(value);
      if(url.protocol!=='https:'||url.username||url.password||url.port||
        /^\/frontdesk(?:-shared)?(?:\/|$)/i.test(decodeURIComponent(url.pathname)))return false;
      message(portalStatus,'正在開啟商家指定頁面…');
      location.replace(url.href);
      return true;
    }catch{return false;}
  }

  async function reconcileAlertDenial(active,error) {
    if(!current(active)||!idToken)return;
    const business=active.store.business,token=idToken,marker=++portalEpoch;
    accessDenialEpoch++;
    portalSignal.abort();
    portalSignal=new AbortController();
    clearPortal();
    for(const key of pending.keys())if(key.startsWith(business+':'))pending.delete(key);
    portalBusy=true;
    refreshPortal.disabled=true;
    message(portalStatus,error.message,true);
    const live=()=>marker===portalEpoch&&token===idToken;
    try{
      const data=await reviewEntry(business);
      if(!live()||redirectToReviewDestination(data))return;
      renderPortal(data);
    }catch(followup){
      if(live())handlePortalError(followup.status===401||followup.status===403?followup:error);
    }finally{
      if(marker===portalEpoch){portalBusy=false;refreshPortal.disabled=false;}
    }
  }

  function handleScopeError(error, active, surface) {
    if (!current(active)) return;
    if (error.status === 401) {
      accessDenialEpoch++;
      handlePortalError(error);
    } else if (error.status === 403) {
      accessDenialEpoch++;
      const deniedBusiness = active.store.business;
      for (const key of pending.keys()) if (key.startsWith(deniedBusiness + ':')) pending.delete(key);
      clearScope();
      message(portalStatus, error.message || '此商家的權限已變更。', true);
      void refreshAccess({ selection: '', reviewBusiness: deniedBusiness, preserveStatus: true });
    } else message(surface, error.message || '暫時無法載入資料。', true);
  }

  function stopIdleAlarm(){
    if (idleAlarm !== null) { window.clearTimeout(idleAlarm); idleAlarm = null; }
  }
  function armFrontdeskIdle(){
    stopIdleAlarm();
    if (!idToken || !idleSession) return;
    // timer-policy: deadline; reason=clear protected shared-desk data when staff idle deadline expires; cleanup=stopIdleAlarm on pagehide or auth failure; test=frontdesk_fresh_login.cjs
    idleAlarm = window.setTimeout(() => {
      idleAlarm = null;
      if(idleSession?.remainingMs())armFrontdeskIdle();else handlePortalError(asError(idleMessage,{status:401,code:'FRONTDESK_IDLE_EXPIRED'}));
    }, Math.min(2147483647,idleSession.remainingMs()));
  }
  function touchFrontdeskIdle(event) {
    if(!event.isTrusted||document.hidden)return;
    // The WebView may resume without visibility events or a timer tick.
    // Request fresh authorization before attempting any activity update.
    // A tap can deliver click after its pointerdown login was already denied.
    const standaloneClick=event.type==='click'&&(!window.PointerEvent||!(event.detail>0));
    const gesture=event.type==='pointerdown'||standaloneClick||(event.type==='keydown'&&!event.repeat);
    if(idleVersion===2&&gesture&&(cacheReturn==='waiting'||idleExpired||(idToken&&idleSession&&!idleSession.remainingMs()))){
      resumeIdle(true);return;
    }
    if(navigator.onLine===false||!idToken||idleTouch||idleSession?.payload({interactive:true})?.operation!=='touch')return;
    if(idleVersion===2&&(routedSelecting||event.target===storePicker||merchantNav?.contains(event.target)||techNav?.contains(event.target)||Date.now()-lastIdleTouchAt<15000))return;
    lastIdleTouchAt=Date.now();
    idleTouch = request('shared-frontdesk.idle',{interactive:true,details:idleVersion===2&&routedBusiness?{business:routedBusiness}:{}}).catch(error => {
      if(error.status===401 || error.status===403)handlePortalError(error);
    }).finally(() => {idleTouch=null;});
  }

  async function start() {
    const requestedBusiness=idleReopenSelection||preferredBusiness;idleReopenSelection='';
    byId('staffDisclosure').open = true;
    stopIdleAlarm();
    idleSession=null;
    idleExpired=false;idleWasHidden=false;idleWasBlurred=false;idleReturnPending=false;lastIdleTouchAt=-Infinity;routedBusiness=null;routedSelecting=false;routedQueued=null;idleVersion=1;
    refreshPortal.textContent='重新整理權限';
    const marker = ++portalEpoch;
    let autoApply = false;
    portalSignal.abort();
    portalSignal = new AbortController();
    idToken = '';
    resumeSelection = '';
    pending.clear();
    clearPortal();
    portalBusy = true;
    refreshPortal.disabled = true;
    refreshPortal.hidden = false;
    message(portalStatus, '正在確認共用櫃檯入口…');
    try {
      const settings = await loadConfig();
      if (marker !== portalEpoch) return;
      ({ config, endpoint } = settings);
      const info = await request('shared-frontdesk.public');
      if (marker !== portalEpoch) return;
      if (!info?.enabled || !liffPattern.test(info.liffId || ''))
        throw asError('目前未開放共用櫃檯，請聯絡總管理員。');
      idleVersion=info.idlePolicyVersion===2?2:1;idleMessage=idleVersion===2?'櫃檯已閒置下線，返回此頁時將自動重新登入。':'櫃檯已閒置 30 分鐘，請重新登入。';
      if ([1,2].includes(info.idlePolicyVersion) && window.FrontdeskBrowserIdle)
        idleSession=window.FrontdeskBrowserIdle.create({liffId:info.liffId,...(idleVersion===2?{scope:config.supabaseUrl+':shared-frontdesk',routed:true}:{})});
      const verified = await signIn(info.liffId, () => marker === portalEpoch, requestedBusiness);
      if (marker !== portalEpoch || !verified) return;
      idToken = verified;
      const data = await reviewEntry(requestedBusiness);
      if (marker !== portalEpoch || redirectToReviewDestination(data)) return;
      message(portalStatus, '已確認 LINE 身分。');
      renderPortal(data, requestedBusiness);
      autoApply = data.staff === null;
    } catch (error) {
      if (marker === portalEpoch) handleAccessReadError(error, requestedBusiness);
    } finally {
      if (marker === portalEpoch) {
        portalBusy = false;
        refreshPortal.disabled = false;
      }
    }
    // The general shared entrance has no trusted merchant. Apply to the
    // global review queue without selecting a merchant from the URL.
    if (marker === portalEpoch && autoApply) await apply();
  }

  async function apply() {
    if (!idToken || portalBusy || staff !== null || applyButton.hidden) return;
    const marker = portalEpoch;
    portalBusy = true;
    applyButton.disabled = true;
    refreshPortal.disabled = true;
    message(portalStatus, '正在送出共用櫃檯資格申請…');
    let committed = false;
    try {
      await request('shared-frontdesk.apply', { write: true });
      committed = true;
      if (marker !== portalEpoch) return;
      const data = await reviewEntry(preferredBusiness);
      if (marker !== portalEpoch || redirectToReviewDestination(data)) return;
      renderPortal(data, preferredBusiness);
      message(portalStatus, '已送出申請，請等待總管理員審核。');
    } catch (error) {
      if (marker === portalEpoch) {
        if ((committed || error.uncertain) && error.status !== 401 && error.status !== 403) {
          applyButton.hidden = true;
          message(portalStatus, '尚未讀回申請結果。請重新整理權限確認，勿重複送審。', true);
        } else handlePortalError(error);
      }
    } finally {
      if (marker === portalEpoch) {
        portalBusy = false;
        applyButton.disabled = false;
        refreshPortal.disabled = false;
      }
    }
  }

  function reviewKind(booking) { return booking.reviewKind === 'modification' ? 'modification' : 'new'; }
  function reviewLabel(booking, status) {
    return (status === 'confirmed' ? '確認' : '拒絕') + (reviewKind(booking) === 'modification' ? '修改預約' : '預約');
  }

  const dayOf = value => /^\d{4}-\d{2}-\d{2}/.test(value || '') ? String(value).slice(0, 10) : '';
  const clockOf = value => /^\d{2}:\d{2}/.test(value || '') ? String(value).slice(0, 5) : '';
  function bookingTime(booking) {
    const day = dayOf(booking.bookingDate) || dayOf(booking.startAt);
    const start = clockOf(booking.startTime) || clockOf(String(booking.startAt || '').slice(11));
    const end = clockOf(booking.endTime) || clockOf(String(booking.endAt || '').slice(11));
    const nextStart = day && dayOf(booking.startAt) > day;
    const nextEnd = day && dayOf(booking.endAt) > (dayOf(booking.startAt) || day);
    return (day || '日期待確認') + ' ' + (nextStart ? '隔日 ' : '') + (start || '時間待確認') +
      (end ? ' ～ ' + end + (nextEnd ? '（跨夜）' : '') : '');
  }

  function serviceList(items) {
    return (Array.isArray(items) ? items : []).map(item => String(item?.title || '未命名項目') +
      (Number(item?.quantity) > 1 ? ' × ' + item.quantity : '')).join('、');
  }

  function bookingContent(booking, { includeContact = true } = {}) {
    const details = node('div');
    details.className = 'booking-details';
    if (includeContact) {
      details.append(node('h3', '預約人：' + (booking.name || '未提供')));
      const contact = node('div'); contact.className = 'booking-contact';
      const rawPhone = String(booking.phone || '').trim();
      const phone = window.BookingContactPhone?.format(rawPhone) ?? rawPhone;
      const dial = window.BookingContactPhone?.dial?.(rawPhone);
      const phoneField = node('p', '電話：');
      if (dial) {
        const link = node('a', phone);
        link.href = 'tel:' + dial;
        phoneField.append(link);
      } else phoneField.append(node('span', phone || '未提供'));
      contact.append(phoneField, node('p', '預約人數：' + (booking.partySize || 1) + ' 位'));
      details.append(contact);
    }
    const people = Array.isArray(booking.participants) && booking.participants.length ? booking.participants :
      [{ services: booking.services, technician: booking.fallbackTechnician }];
    for (const [index, person] of people.entries()) {
      if (!person) continue;
      const participant = node('section');
      participant.append(node('h4', '第 ' + (Number(person.position) || index + 1) + ' 位'+(person.friendName?' · '+person.friendName:'')),
        node('p', '預約項目：' + (serviceList(person.services) || '未提供')),
        node('p', '預約技師：' + (person.technician || '現場安排')));
      if (person.note) participant.append(node('p', '個別備註：' + person.note));
      details.append(participant);
    }
    if (booking.note && !people.some(person => person?.note === booking.note)) details.append(node('p', '會員備註：' + booking.note));
    if (booking.adminNote) details.append(node('p', '管理端說明：' + booking.adminNote));
    return details;
  }

  function renderBookings(active, result) {
    if (!current(active)) return;
    active.rejectionSettings = result?.rejectionSettings || {};
    active.conflictCadence = result?.conflictCadence ?? null;
    bookingList.replaceChildren();
    const bookings = (Array.isArray(result?.bookings) ? result.bookings : []).filter(booking =>
      booking && uuid.test(booking.id || '') &&
      booking.status === (active.bookingView==='confirmed'?'confirmed':'pending') &&
      (active.bookingView!=='new' || reviewKind(booking)==='new') &&
      (active.bookingView!=='modification' || reviewKind(booking)==='modification'));
    const currentIds = new Set(bookings.map(booking => recordKey(active, booking.id)));
    // Only a complete single-page queue tells us a pending row is absent.
    // A different page must not discard a previous delivery's frozen request.
    if (!active.tech && active.bookingView === 'pending' && active.page.index === 0 && !active.page.next) {
      for (const key of pending.keys()) {
        if (key.startsWith(active.store.business + ':') && !currentIds.has(key) && !active.writes.has(key)) pending.delete(key);
      }
    }
    for (const booking of bookings) {
      const key = recordKey(active, booking.id);
      // An explicit confirmed row settles the pending review state. Absence
      // from a technician's filtered list does not settle anything.
      if (booking.status === 'confirmed' && !active.writes.has(key)) pending.delete(key);
      const card = node('article'); card.className = 'shared-card booking-card';
      card.dataset.bookingId = booking.id;
      if (booking.status === 'pending' && !booking.cancellationPending && reviewKind(booking) === 'new') {
        card.dataset.bookingTone = 'pending';
      }
      const head = node('div'); head.className = 'shared-card-heading';
      const badge = node('span', booking.cancellationPending ? '取消待審核' : booking.status === 'confirmed' ? '已確認' : reviewKind(booking) === 'modification' ? '修改待確認' : '待確認');
      badge.className = 'shared-badge'; badge.dataset.status = booking.status;
      head.append(node('strong', bookingTime(booking)), badge);
      card.append(head, bookingContent(booking));
      const comparison=window.FrontdeskMemberEditComparison?.render(booking.memberEditComparison);
      if(comparison)card.append(comparison);
      if (booking.cancellationPending) card.append(node('p', '取消申請請交由商家管理員處理。'));
      else if (typeof booking.updatedAt === 'string' && booking.updatedAt) {
        const actions = node('div'); actions.className = 'booking-actions';
        const frozen = pending.get(key);
        for (const status of booking.status === 'pending' ? ['confirmed', 'rejected'] : []) {
          if (!mayWrite(active.store, status) || (frozen && (frozen.details.status !== status ||
              (frozen.action === 'shared-frontdesk.booking.reject-phone' && !active.store.canConfirm)))) continue;
          const button = node('button', frozen ? '重試相同操作' : reviewLabel(booking, status));
          button.type = 'button';
          button.dataset.reviewStatus = status;
          button.className = status === 'rejected' ? 'danger' : '';
          button.addEventListener('click', () => openReview(active, booking, status, button));
          actions.append(button);
        }
        if (!frozen && booking.editUnavailableReason) {
          const hint=node('p',window.FrontdeskBookingEditForm.unavailableMessage(booking.editUnavailableReason));
          hint.className='muted';card.append(hint);
        } else if (!frozen && (booking.participants || []).length) {
          const edit = node('button','修改預約'); edit.type='button'; edit.className='secondary';
          edit.onclick=()=>void openSharedBookingEditor(active,booking,edit); actions.append(edit);
        }
        if (actions.childElementCount) card.append(actions);
      }
      bookingList.append(card);
    }
    const label=window.FrontdeskTechnicianTabs?.emptyLabel(active.bookingView)||'待處理';
    message(byId('bookingStatus'), bookings.length ? '共 ' + bookings.length + ' 筆'+label+'預約。' : '目前沒有'+label+'的預約。');
  }

  const bookingViewPicker=byId('sharedBookingView');
  const sharedEditor=byId('sharedBookingEditor');
  let editing=null;
  const editAttempts=new Map();

  function paintBookingStatus(active){
    for(const button of statusTabs?.querySelectorAll('[data-view]')||[])button.setAttribute('aria-pressed',String(button.dataset.view===active.bookingView));
  }
  function switchBookingView(view){
    const active=scope;
    if(!current(active)||!canRead(active.store))return;
    active.bookingView=view;paintBookingStatus(active);
    active.page={index:0,cursors:[null],next:null,loading:false};
    bookingList.replaceChildren();
    void loadBookings(active);
  }
  bookingViewPicker?.addEventListener('change',()=>switchBookingView(bookingViewPicker.value==='confirmed'?'confirmed':'pending'));

  statusTabs?.addEventListener('click',event=>{
    const button=event.target.closest('[data-view]');
    if(!button||!current(scope)||scope.writes.size||editing||reviewDialog.open||button.dataset.view===scope.bookingView)return;
    switchBookingView(button.dataset.view);
  });

  function closeSharedBookingEditor(force=false){
    const old=editing;
    if(!force&&old?.saving)return;
    editing=null;
    old?.disposeRequiredGuidance?.();
    if(sharedEditor?.open)sharedEditor.close();
    sharedEditor?.replaceChildren();
    if(!force&&old?.opener?.isConnected)old.opener.focus({preventScroll:true});
  }

  sharedEditor?.addEventListener('cancel',event=>{event.preventDefault();closeSharedBookingEditor();});

  async function openSharedBookingEditor(active,booking,opener){
    if(!current(active)||!sharedEditor||editing)return;
    const state={active,opener,saving:false};editing=state;
    const isCurrent=()=>editing===state&&current(active)&&sharedEditor.open;
    const key=recordKey(active,booking.id);
    const heading=node('header');heading.className='frontdesk-edit-heading';
    const title=node('h2','修改預約');title.id='sharedBookingEditorTitle';title.tabIndex=-1;
    heading.append(title,node('p',bookingTime(booking)));
    const feedback=node('p','正在載入可選項目…');feedback.className='frontdesk-edit-feedback';feedback.setAttribute('role','status');
    const close=node('button','關閉');close.type='button';close.onclick=()=>closeSharedBookingEditor();
    sharedEditor.replaceChildren(heading,feedback,close);sharedEditor.showModal();
    try{
      const options=await request('shared-frontdesk.booking.edit.options',{active,details:{bookingId:booking.id}});
      if(!isCurrent())return;
      if(options?.bookingId!==booking.id||!options.updatedAt||!options.participants?.length)throw Error('無法確認預約資料，請重新整理。');
      heading.append(node('p','可調整人數、技師、服務及同日時間，原日期及預約狀態不變。'));
      close.remove();feedback.textContent='儲存後會通知相關人員。';
      const {form,readSelection,cancel,save,dispose}=window.FrontdeskBookingEditForm({node,options,feedback,close:closeSharedBookingEditor,
       onSlotError:error=>{if(error.status===401||error.status===403){handleScopeError(error,active,feedback);return true;}return false;},
       loadSlots:participants=>request('shared-frontdesk.booking.edit.slots',{active,details:{bookingId:booking.id,expectedUpdatedAt:options.updatedAt,participants}})});
      state.disposeRequiredGuidance=dispose;
      const inputs=()=>form.querySelectorAll('fieldset');
      const freeze=()=>{for(const input of inputs())input.disabled=true;save.disabled=false;save.textContent='重試相同操作';feedback.textContent='尚未確認儲存結果，請重試相同操作。';};
      if(editAttempts.has(key))freeze();
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!isCurrent()||state.saving)return;
        let body=editAttempts.get(key);
        if(!body){
          const selection=readSelection();
          if(!selection){feedback.textContent='請選擇一個可預約時段。';return;}
          if(!window.confirm('確定儲存這筆預約的修改，並通知相關人員？'))return;
          body={bookingId:booking.id,expectedUpdatedAt:options.updatedAt,requestId:crypto.randomUUID(),...selection};
          editAttempts.set(key,body);
        }
        state.saving=true;
        for(const input of inputs())input.disabled=true;
        cancel.disabled=true;save.disabled=true;feedback.textContent='正在儲存修改…';
        try{
          const data=await request('shared-frontdesk.booking.edit.save',{active,details:body,write:true});
          if(!isCurrent())return;
          if(typeof data?.changed!=='boolean')throw asError('尚未確認儲存結果。',{uncertain:true});
          editAttempts.delete(key);
          state.saving=false;closeSharedBookingEditor();
          void loadBookings(active,data.changed?'預約已修改，通知已排程。':'預約內容未變更，不會發送通知。');
        }catch(error){
          if(!isCurrent())return;
          if(error.status===401||error.status===403){editAttempts.delete(key);handleScopeError(error,active,feedback);return;}
          if(error.uncertain)freeze();
          else{
            editAttempts.delete(key);
            for(const input of inputs())input.disabled=false;
            feedback.textContent=error.code==='BOOKING_CONFLICT'?'預約已更新，請關閉並重新整理後再修改。':error.message;
          }
          save.disabled=error.code==='BOOKING_CONFLICT';cancel.disabled=false;
        }finally{state.saving=false;}
      };
      sharedEditor.append(form);title.focus({preventScroll:true});
    }catch(error){
      if(!isCurrent())return;
      handleScopeError(error,active,feedback);
    }
  }

  function queueCursor(value) {
    if (!value || typeof value.id !== 'string' || !uuid.test(value.id) ||
        typeof value.startAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value.startAt))
      return null;
    return { id: value.id, startAt: value.startAt };
  }

  function updateBookingPagination(active) {
    if (!current(active)) return;
    const { index, next, loading } = active.page;
    pagination.hidden = index === 0 && !next;
    previousBookings.disabled = loading || index === 0;
    nextBookings.disabled = loading || !next;
    byId('bookingPageLabel').textContent = '第 ' + (index + 1) + ' 頁';
  }

  function changeBookingPage(direction) {
    const active = scope;
    if (!current(active) || !canRead(active.store) || active.page.loading) return;
    const { index, next, cursors } = active.page;
    if (direction > 0 && next) void loadBookings(active, '', { index: index + 1, cursor: next });
    if (direction < 0 && index > 0) void loadBookings(active, '', { index: index - 1, cursor: cursors[index - 1] });
  }

  async function loadBookings(active, success = '', navigation = null) {
    if (!current(active) || !canRead(active.store)) return;
    const seq = ++active.readSeq;
    const page = active.page;
    const index = navigation ? navigation.index : page.index;
    const cursor = navigation ? navigation.cursor : page.cursors[index];
    const status = byId('bookingStatus');
    message(status, '正在載入 ' + active.store.name + ' 的預約…');
    byId('refreshBookings').disabled = true;
    page.loading = true;
    updateBookingPagination(active);
    try {
      const action=active.tech?'shared-frontdesk.booking.technician.list':active.bookingView==='confirmed'?'shared-frontdesk.booking.edit.list':'shared-frontdesk.bookings';
      const data=await request(action,{active,details:{...(active.tech?{technicianId:active.tech.technicianId,status:active.bookingView}:{}),...(cursor?{cursor}:{})}});
      if (current(active) && seq === active.readSeq) {
        page.index = index;
        page.cursors = [...page.cursors.slice(0, index), cursor || null];
        const next = queueCursor(data?.nextCursor);
        page.next = next && !page.cursors.some(prior => prior?.id === next.id && prior.startAt === next.startAt) ? next : null;
        renderBookings(active, data);
        if (success){message(status,success+' '+status.textContent);if(active.tech)void loadTechnicianNav(active.store.business);}
      }
    } catch (error) {
      if (current(active) && seq === active.readSeq) handleScopeError(error, active, status);
    } finally {
      if (current(active) && seq === active.readSeq) {
        byId('refreshBookings').disabled = false;
        page.loading = false;
        updateBookingPagination(active);
      }
    }
  }

  function conflictStarts(booking, cadence) {
    const day = dayOf(booking.bookingDate || booking.startAt);
    const startDay = dayOf(booking.startAt) || day;
    const endDay = dayOf(booking.endAt);
    const toMinutes = clock => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)
      ? Number(clock.slice(0,2)) * 60 + Number(clock.slice(3,5)) : null;
    const start = toMinutes(clockOf(booking.startTime) || clockOf(String(booking.startAt || '').slice(11)));
    const end = toMinutes(clockOf(booking.endTime) || clockOf(String(booking.endAt || '').slice(11)));
    if (!day || start === null) return [];
    const startOffset = startDay > day ? 1440 : 0;
    const lower = start + startOffset;
    const minutes = Number(booking.totalDurationMinutes);
    const crossesMidnight = endDay ? endDay > startDay : end <= start;
    const upper = Number.isInteger(minutes) && minutes > 0 && minutes <= 1440 ? lower + minutes :
      end === null ? null : end + startOffset + (crossesMidnight ? 1440 : 0);
    if (upper === null || upper < lower || upper - lower > 1440) return [];
    return window.FrontdeskConflictCadence.starts(lower, upper, cadence).map(time => ({
      value: time, label: (startOffset || toMinutes(time) < start ? '隔日 ' : '') + time
    }));
  }

  function selectField(label, values) {
    const wrapper = node('label', label), select = node('select');
    for (const item of values) {
      const option = node('option', item.label);
      option.value = item.value;
      select.append(option);
    }
    wrapper.append(select);
    return { wrapper, select };
  }

  function rejectionReasonSettings(active, booking) {
    const base = active.rejectionSettings;
    const policy = reviewKind(booking) === 'modification' ? base.modification || base : base;
    return {
      label: String(policy.dropdownTitle || '拒絕原因'),
      reasons: (Array.isArray(policy.reasons) ? policy.reasons : []).filter(row =>
        row && reasonPattern.test(row.id || '') && row.enabled !== false &&
        (row.requiresConflictTime !== true || (active.store.canConfirm && active.store.canReject))),
    };
  }

  function openReview(active, booking, status, trigger) {
    if (!current(active) || active.page.loading || !mayWrite(active.store, status) ||
        booking.status !== 'pending' || booking.cancellationPending) return;
    const key = recordKey(active, booking.id);
    if (active.writes.has(key)) return;
    const saved = pending.get(key);
    if (saved && (saved.details.status !== status ||
      (saved.action === 'shared-frontdesk.booking.reject-phone' && !active.store.canConfirm))) return;
    closeReview();
    const form = node('form');
    form.noValidate = true;
    const title = node('h2', reviewLabel(booking, status));
    title.id = 'reviewTitle';
    form.append(title, node('p', active.store.name + '｜' + bookingTime(booking)),
      node('p', '預約人：' + (booking.name || '未提供')));
    const feedback = node('p');
    feedback.setAttribute('role', 'status');
    const actions = node('div');
    actions.className = 'booking-actions';
    const cancel = node('button', '取消'); cancel.type = 'button'; cancel.className = 'secondary';
    const submit = node('button', '送出'); submit.type = 'submit'; submit.className = status === 'rejected' ? 'danger' : '';
    cancel.addEventListener('click', () => { closeReview(); if (trigger.isConnected) trigger.focus(); });
    actions.append(cancel, submit);

    let rejectionFields = null;
    let frozen = saved || null;
    if (status === 'rejected') {
      const policy = rejectionReasonSettings(active, booking);
      const reasonOptions = policy.reasons.map(row => ({ value: row.id, label: String(row.label || row.id) }));
      if (frozen && !reasonOptions.some(row => row.value === frozen.details.rejectionReason))
        reasonOptions.push({ value: frozen.details.rejectionReason, label: '已送出的拒絕原因' });
      const reason = selectField(policy.label, [{ value: '', label: reasonOptions.length ?
        '請選擇拒絕原因' : '目前沒有可用的拒絕原因' }, ...reasonOptions]);
      if (!active.store.canConfirm) {
        form.append(node('p', '登記衝突預約會同時拒絕原預約並確認現場預約，須同時具備確認與拒絕權限。'));
      }
      const vacation = node('fieldset'), conflict = node('fieldset');
      vacation.append(node('legend', '休假技師（至少勾選一位）'));
      conflict.append(node('legend', '登記電話／現場預約'),
        node('p', '這個原因會拒絕原預約並登記現場預約。只可選原預約區間內的開始時間。'));
      const technicians = new Map();
      for (const item of Array.isArray(booking.vacationTechnicians) ? booking.vacationTechnicians : []) {
        if (item && uuid.test(item.id || '') && !technicians.has(item.id)) technicians.set(item.id, item.name || '未命名技師');
      }
      for (const id of frozen?.details.vacationTechnicianIds || [])
        if (!technicians.has(id)) technicians.set(id, '原選擇技師（名單已更新）');
      if (!technicians.size) vacation.append(node('p', '原預約沒有可選的休假技師。'));
      const boxes = [];
      for (const [id, name] of technicians) {
        const label = node('label'); label.className = 'vacation-option';
        const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.value = id;
        checkbox.checked = frozen?.details.vacationTechnicianIds?.includes(id) === true;
        label.append(checkbox, node('span', name)); vacation.append(label); boxes.push(checkbox);
      }
      const cadenceApi = window.FrontdeskConflictCadence;
      const cadence = cadenceApi.effective({ conflictCadence: active.conflictCadence });
      const starts = conflictStarts(booking, cadence);
      if (frozen?.details.startTime && !starts.some(row => row.value === frozen.details.startTime))
        starts.push({ value: frozen.details.startTime, label: '原選擇：' + frozen.details.startTime });
      const clock = selectField('衝突預約時間（每 ' + cadence.startStep + ' 分鐘）', [{ value: '', label: '請選擇開始時間' }, ...starts]);
      const durations = cadenceApi.durations(cadence);
      const savedDuration = frozen?.details.totalDurationMinutes;
      if (Number.isInteger(savedDuration) && !durations.includes(savedDuration)) durations.push(savedDuration);
      const duration = selectField('衝突預約總時長（每次加 ' + cadence.durationStep + ' 分鐘）', [{ value: '', label: '請選擇總時長' },
        ...durations.map(minutes => ({ value: String(minutes), label: minutes + ' 分鐘' }))]);
      clock.select.setAttribute('aria-label', '衝突預約時間');
      duration.select.setAttribute('aria-label', '衝突預約總時長');
      conflict.append(clock.wrapper, duration.wrapper);
      reason.select.value = frozen?.details.rejectionReason || '';
      clock.select.value = frozen?.details.startTime || '';
      duration.select.value = String(frozen?.details.totalDurationMinutes || '');
      form.append(reason.wrapper, vacation, conflict);
      rejectionFields = { policy, reason: reason.select, vacation, conflict, boxes, clock: clock.select, duration: duration.select };
    }
    form.append(feedback, actions);
    reviewDialog.append(form);

    const chosenPolicy = () => rejectionFields?.policy.reasons.find(item => item.id === rejectionFields.reason.value);
    const selectedVacations = () => rejectionFields?.boxes.filter(checkbox => checkbox.checked).map(checkbox => checkbox.value) || [];
    const requiresConflict = () => frozen ? frozen.action === 'shared-frontdesk.booking.reject-phone' : chosenPolicy()?.requiresConflictTime === true;
    const requiresVacations = () => frozen ? Boolean(frozen.details.vacationTechnicianIds?.length) : chosenPolicy()?.hasVacationTechnicians === true;
    const canSubmit = () => {
      if (!current(active) || !mayWrite(active.store, status) || active.writes.has(key)) return false;
      if (frozen || status === 'confirmed') return true;
      if (!chosenPolicy()) return false;
      const selected = selectedVacations();
      if (requiresVacations() && (!selected.length || selected.length > 10)) return false;
      return !requiresConflict() ||
        (Boolean(rejectionFields.clock.value) && Number(rejectionFields.duration.value) > 0);
    };
    const update = () => {
      if (rejectionFields) {
        rejectionFields.conflict.hidden = !requiresConflict();
        rejectionFields.vacation.hidden = !requiresVacations();
      }
      const saving = active.writes.has(key);
      for (const control of form.querySelectorAll('select,input')) control.disabled = saving || Boolean(frozen);
      submit.textContent = saving ? '正在送出…' : frozen ? '重試相同操作' :
        requiresConflict() ? '確認拒絕並登記現場預約' : '送出' + reviewLabel(booking, status);
      submit.disabled = !canSubmit();
    };
    form.addEventListener('change', update);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!canSubmit()) return;
      if (!frozen) {
        const details = { bookingId: booking.id, status, expectedUpdatedAt: booking.updatedAt, requestId: crypto.randomUUID() };
        if (status === 'rejected') details.rejectionReason = rejectionFields.reason.value;
        if (requiresVacations()) details.vacationTechnicianIds = selectedVacations();
        let action = 'shared-frontdesk.booking.update';
        if (requiresConflict()) {
          action = 'shared-frontdesk.booking.reject-phone';
          details.phoneRequestId = 'PHONE-' + crypto.randomUUID();
          details.startTime = rejectionFields.clock.value;
          details.totalDurationMinutes = Number(rejectionFields.duration.value);
        }
        frozen = { action, details };
      }
      pending.set(key, frozen);
      active.writes.add(key);
      // Ignore a booking list that was requested before this decision.
      active.readSeq++;
      update();
      message(feedback, '');
      try {
        await request(frozen.action, { active, details: frozen.details, write: true });
        pending.delete(key);
        if (!current(active)) return;
        closeReview();
        void loadBookings(active, reviewLabel(booking, status) + '已完成。');
      } catch (error) {
        if (!current(active)) return;
        if (error.status === 401 || error.status === 403) {
          pending.delete(key);
          handleScopeError(error, active, feedback);
        } else if (error.uncertain) {
          if (trigger.isConnected) {
            trigger.textContent = '重試相同操作';
            for (const button of trigger.parentElement.querySelectorAll('button[data-review-status]'))
              if (button !== trigger) button.hidden = true;
          }
          message(feedback, '結果尚未確認。可使用「重試相同操作」，不會改用另一個操作識別碼。', true);
        } else {
          pending.delete(key);
          frozen = null;
          message(feedback, error.message || '操作尚未完成。', true);
        }
      } finally {
        active.writes.delete(key);
        if (reviewDialog.contains(form) && current(active)) update();
      }
    });
    reviewDialog.showModal();
    update();
    if (rejectionFields && !frozen) rejectionFields.reason.focus();
    else cancel.focus();
  }

  refreshPortal.addEventListener('click', () => {
    if (idleExpired && window.liff?.isInClient?.() && typeof window.liff.openWindow==='function') {
      const target=new URL(location.href);target.searchParams.delete(loginMarker);
      window.liff.openWindow({url:target.href,external:true});
      return;
    }
    void refreshAccess();
  });
  applyButton.addEventListener('click', () => void apply());
  storePicker.addEventListener('change', () => selectStore(storePicker.value));
  verifyNotificationButton.addEventListener('click', () => { if (scope) void verifyNotifications(scope); });
  previousBookings.addEventListener('click', () => changeBookingPage(-1));
  nextBookings.addEventListener('click', () => changeBookingPage(1));
  byId('refreshBookings').addEventListener('click', () => { if (scope){void loadBookings(scope);if(scope.tech)void loadTechnicianNav(scope.store.business);} });
  reviewDialog.addEventListener('cancel', event => { event.preventDefault(); closeReview(); });
  document.addEventListener('click',touchFrontdeskIdle,true);
  document.addEventListener('change',touchFrontdeskIdle,true);
  for(const type of ['pointerdown','keydown','input','wheel','touchmove'])document.addEventListener(type,event=>{if(idleVersion===2)touchFrontdeskIdle(event);},{capture:true,passive:true});
  window.addEventListener('pagehide', event => {
    // Remember only the selection, never the previous grants or staff.
    if(event.persisted&&idleVersion===2)idleReopenSelection=scope?.store.business||routedBusiness||idleReopenSelection;
    cacheReturn='suspended';idleReturnPending=false;
    stopIdleAlarm();
    portalEpoch++;
    portalSignal.abort();
    idToken = '';
    pending.clear();
    clearPortal();
  });
  window.addEventListener('pageshow', event => {
    if(!event.persisted||cacheReturn!=='suspended')return;
    cacheReturn='waiting';idleWasHidden=document.hidden;
    resumeIdle(true);
  });
  // Reconcile pending sign-up and previously loaded grants when returning to
  // the page, without polling or copying protected data to shared storage.
  const reconcileForeground=()=>{
    if(document.visibilityState!=='visible'||navigator.onLine===false||!idToken||portalBusy)return;
    const selection=scope?.store.business||storePicker.value||resumeSelection;
    resumeSelection='';
    void refreshAccess({selection,preserveActiveDraft:true});
  };
  function resumeIdle(returning=false){
    // Never use a visibility change before pageshow to start a second login.
    if(cacheReturn==='suspended')return true;
    if(idToken&&idleSession&&!idleSession.remainingMs())handlePortalError(asError(idleMessage,{status:401,code:'FRONTDESK_IDLE_EXPIRED'}));
    if(!cacheReturn&&(idleVersion!==2||!idleExpired))return false;
    if(returning&&!document.hidden)idleReturnPending=true;
    if(idleReturnPending&&!document.hidden&&navigator.onLine!==false&&(cacheReturn||!portalBusy)){
      cacheReturn=null;idleReturnPending=false;void start();
    }
    return true;
  }
  document.addEventListener('visibilitychange',event=>{
    if(document.visibilityState==='hidden'){reentryGeneration++;idleWasHidden=true;idleReturnPending=false;}
    else {const returned=idleWasHidden||event?.isTrusted;idleWasHidden=false;if(!resumeIdle(returned))reconcileForeground();}
  });
  window.addEventListener('blur',()=>{idleWasBlurred=true;idleReturnPending=false;});
  window.addEventListener('focus',event=>{const returned=idleWasBlurred||event?.isTrusted;idleWasBlurred=false;if(cacheReturn||idleVersion===2)resumeIdle(returned);});
  window.addEventListener('offline',()=>{reentryGeneration++;});
  window.addEventListener('online',()=>{if(!resumeIdle(false))reconcileForeground();});
  void start();
})();
