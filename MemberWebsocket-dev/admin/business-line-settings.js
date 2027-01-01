(() => {
  'use strict';
  const modules = {
    membership: ['members', '會員卡', 'member', 'memberLiffId'],
    points: ['cards', '集點卡', 'points', 'pointsLiffId'],
    events: ['events', '活動票券', 'event', 'eventLiffId'],
    calendar: ['calendar', '活動日曆', 'calendar', 'calendarLiffId'],
    booking: ['booking', '預約', 'booking', 'bookingLiffId'],
    technician: ['technician', '技師', 'technician', null],
  };
  // The shared admin panel displays the booking admin-notification route.
  // Auth and notification credentials continue to use separate, protected writes.
  const businessLogin = {
    adminChannelId: '商家管理端 Login Channel ID',
    adminLiffId: '商家管理端 LIFF ID',
  };
  const featureGuides = {
    membership: '會員加入與會員卡入口：設定會員卡 LIFF；需要會員通知時再設定通知通道。',
    points: '集點與兌換入口：設定集點卡 LIFF；需要集點通知時再設定通知通道。',
    events: '活動與票券入口：設定活動票券 LIFF；需要票券通知時再設定通知通道。',
    calendar: '活動日曆入口：設定日曆 LIFF。目前沒有自動 LINE 推播事件，不必另外設定通知接收用途。',
    booking: '線上預約入口：設定預約 LIFF；預約管理員通知與會員通知可分開設定。',
    technician: '技師申請入口：設定專用 LIFF、技師申請官方帳號與通知通道。',
  };
  // Examples describe existing delivery conditions, not new notification
  // triggers. In particular, activating a membership does not itself push
  // a message to administrators.
  const notificationScenarios = {
    membership: [
      ['首次入會', '用戶完成加入會員的程序。', '目前不會自動通知管理員。', '重整、重試或再次開啟會員卡不會因此額外推播。'],
      ['會員權益發放', '一般管理員成功發放服務時數，符合該發放流程的通知條件。', '實際獲得權益的同商家會員。', '選擇不通知、測試帳號、相同請求重試或此用途停用。'],
    ],
    points: [
      ['集點發放', '一般管理員成功發放集點卡點數，符合該發放流程的通知條件。', '本次收到點數的同商家會員。', '僅查詢點數、未成功發放、測試帳號、已處理的相同操作或停用通知。'],
    ],
    events: [
      ['活動與票券', '建立活動、領取票券及發放依各自活動規則處理。', '符合活動條件的同商家會員；僅既有流程實際提供通知時才推播。', '單純建立或查看活動、票券，不等於已發送 LINE 通知。'],
    ],
    calendar: [
      ['活動日曆', '會員查看已公開的活動日期。', '沒有自動 LINE 推播；會員在日曆查看。', '新增或編輯日期不會因此自動推播。'],
    ],
    booking: [
      ['管理員預約通知', '用戶送出新預約或直接取消預約。', '同商家符合通知資格、已綁定個人通知 LINE 的管理員。', '未綁定、未開通、通知停用或重複事件；不因查看預約而通知。'],
      ['會員預約通知', '符合既有預約確認、未通過、提醒等通知條件。', '該筆預約的會員。', '通知停用、未達提醒條件、已處理的相同事件；用戶自行取消不另發會員通知。'],
    ],
    technician: [
      ['技師審核通知', '管理員審核技師申請，且符合通知設定。', '接受審核的該位技師。', '未審核或未設定有效通知通道；技師仍可在入口查看結果。'],
    ],
  };
  function notificationGuide(feature) {
    const region=node('section','','business-line-scenario-guide');
    region.dataset.lineNotificationScenario=feature;
    region.append(node('h3','通知情境'));
    for(const [title,trigger,recipient,excluded] of notificationScenarios[feature]||[]){
      const card=node('article','','business-line-scenario-card');
      card.append(node('h4',title));
      const list=node('dl');
      for(const [label,description] of [['觸發',trigger],['收件者',recipient],['不通知',excluded]]){
        const row=node('div');row.append(node('dt',label),node('dd',description));list.append(row);
      }
      card.append(list);region.append(card);
    }
    return region;
  }
  let grants = {}, tenant = null, loading = false, saving = false, activeFeature = null, navSignature = '';
  let adapter = null, generation = 0, shared = null, settingsApproved = false, delegated = false;
  const views = new Map();
  const nativeFeaturePreparation=()=>!adapter&&Boolean(window.NativeAdminWorkbench?.getSession?.()||window.NativeAdminWorkbench?.isPreparingFeatures?.());
  const nativeTechnicianPreparation=()=>!adapter&&(nativeFeaturePreparation()||window.NativeAdminWorkbench?.isPreparingTechnicianSchedule?.()===true);
  const canConfigureLine=(feature,current)=>current?.features?.[feature]===true
    || (nativeFeaturePreparation() && Array.isArray(current?.configurableLineFeatures)
      && current.configurableLineFeatures.includes(feature));
  let ownerFeatureFence = null, personalNotice = null, observedBooking = null, merchantNameView = null;
  const revokedCodes=new Set(['AUTH_REQUIRED','AUTH_INVALID','TENANT_REAUTH_REQUIRED','TENANT_NOT_STARTED','TENANT_EXPIRED','TENANT_SUSPENDED','FEATURE_DISABLED','BUSINESS_FORBIDDEN','MERCHANT_SETTING_FORBIDDEN','PLATFORM_APPLICATION_NOT_APPROVED','PLATFORM_APPLICATION_NOT_FOUND','PLATFORM_QUALIFICATION_REQUIRED','PLATFORM_QUALIFICATION_SUSPENDED']);
  const find = id => adapter?.root.querySelector('#' + id) || (!adapter ? document.getElementById(id) : null);
  const navNode = () => adapter ? adapter.root.querySelector('[data-line-feature-nav]') : find('businessLineFeatureNav');
  const contentNode = () => adapter ? adapter.root.querySelector('[data-line-feature-content]') : find('businessLineFeatureContent');
  const domId = id => (adapter ? 'merchant-' : '') + id;
  // Feature forms deliberately use noValidate because LIFF URLs are normalized
  // before validation. Validate explicitly and direct focus to the invalid
  // visible field, including in standalone merchant settings.
  const validForm = form => {
    if(form.checkValidity())return true;
    const invalid=[...form.elements].find(field=>typeof field.checkValidity==='function'
      && !field.disabled && !field.checkValidity());
    invalid?.focus?.();
    return false;
  };
  function discard(view) {
    view.technician?.dispose();
    for(const input of view.section.querySelectorAll('input'))input.value='';
    view.pending=null;view.dirty.clear();
    for(const route of view.routes?.values()||[]){for(const input of route.form.querySelectorAll('input'))if(input.type!=='checkbox')input.value='';route.pending=null;route.dirty=false;}
    view.section.remove();
  }
  function syncAdminNoticeShortcut(business,owner) {
    const status=document.getElementById('businessWorkspaceStatus');
    let link=status?.querySelector('[data-personal-admin-notice-link]');
    if(!status||!owner||!business){link?.remove();return;}
    if(!link){
      link=node('a','管理員通知｜綁定與測試','button button-outline');
      link.dataset.personalAdminNoticeLink='true';
      link.dataset.businessSwitch='true';
      status.append(link);
    }
    link.href='/admin/?'+new URLSearchParams({settings:'shared',merchant:business});
  }
  function clearDelegatedNotice() {
    const toggle=document.querySelector('[data-personal-admin-notice-toggle]');
    const region=document.querySelector('[data-delegated-admin-notice]');
    if(region?.querySelector('[data-merchant-recipient-binding]'))window.MerchantNotificationRecipients?.clear?.();
    toggle?.remove();region?.remove();
  }
  function noticeTenant() {
    if(!delegated)return tenant;
    if(!personalNotice||!tenant)return null;
    return {...tenant,features:{booking:true},moduleLine:{booking:{notifications:{admin:personalNotice}}}};
  }
  function syncDelegatedNotice() {
    const status=document.getElementById('businessWorkspaceStatus');
    if(!status||!delegated||!personalNotice||!tenant){clearDelegatedNotice();return;}
    let toggle=status.querySelector('[data-personal-admin-notice-toggle]');
    let region=document.querySelector('[data-delegated-admin-notice]');
    if(!toggle||!region){
      clearDelegatedNotice();
      toggle=node('button','管理員通知｜綁定與測試','button button-outline');
      toggle.type='button';toggle.dataset.personalAdminNoticeToggle='true';
      toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','delegatedPersonalNotice');
      region=node('section','','business-line-settings');
      region.id='delegatedPersonalNotice';region.dataset.delegatedAdminNotice='true';region.hidden=true;
      status.append(toggle);status.after(region);
      toggle.addEventListener('click',()=>{
        if(!personalNotice||!tenant||!region.isConnected)return;
        region.hidden=!region.hidden;
        toggle.setAttribute('aria-expanded',String(!region.hidden));
        if(region.hidden){
          // Stop proof timers while collapsed, but keep the test section and its
          // pending operation ID alive until the same scope is revoked or left.
          window.MerchantNotificationRecipients?.clear?.();
        }else renderPersonalNotice(region);
      });
    }
    if(!region.hidden)renderPersonalNotice(region);
  }
  function ownerFeatures(scope,version,snapshot) {
    // This is tenant feature state, not the personal settings ACL. Hiding
    // the editor must never erase a known module revocation.
    if(!ownerFeatureFence||ownerFeatureFence.scope!==scope||version>ownerFeatureFence.version){
      ownerFeatureFence={scope,version,features:{...snapshot}};
    }else if(version===ownerFeatureFence.version){
      const previous=ownerFeatureFence.features;
      const narrowed=Object.fromEntries(Object.entries(previous)
        .map(([key,value])=>[key,value===true&&snapshot[key]===true]));
      // Operational grants report only a negative merchant technician flag.
      // Omission is not revocation; a known disable stays sticky until a
      // newer authoritative tenant version arrives.
      if(previous.technician===false||snapshot.technician===false)narrowed.technician=false;
      else if(previous.technician===true)narrowed.technician=true;
      ownerFeatureFence.features=narrowed;
    }
    return {...ownerFeatureFence.features};
  }
  // Only verified same-merchant settings/rename responses may advance the
  // display name. A rename changes neither the configuration version used
  // for writes nor the user's credentials or notification bindings.
  function applyVerifiedName(row) {
    if(!tenant || row?.id!==tenant.id || row.slug!==tenant.slug
      || typeof row.name!=='string' || !row.name.trim() || !Number.isSafeInteger(row.version))return;
    if(merchantNameView && merchantNameView.id===row.id && row.version<merchantNameView.version)return merchantNameView;
    const changed=merchantNameView?.name!==row.name || merchantNameView?.id!==row.id;
    merchantNameView={id:row.id,slug:row.slug,name:row.name,version:row.version};
    if(changed)adapter?.onNameUpdate?.(merchantNameView);
    for(const view of views.values())if(view.merchantName)view.merchantName.textContent=row.name;
    return merchantNameView;
  }
  function clear({preserveAdminNotice=false,preserveLookup=false}={}) {
    generation++;settingsApproved=false;
    if(!preserveAdminNotice){syncAdminNoticeShortcut('',false);clearDelegatedNotice();personalNotice=null;observedBooking=null;}
    if(!adapter && tenant?.slug)window.BusinessWorkspace?.setLineSettingsAccess?.(tenant.slug,false);
    for(const view of views.values())discard(view);views.clear();
    if(!preserveAdminNotice){
      window.MerchantNotificationRecipients?.clear?.();
      document.querySelectorAll('[data-merchant-shared-shortcut],[data-merchant-admin-self-notice]').forEach(n=>n.remove());
    }
    if(shared){for(const input of shared.form.querySelectorAll('input'))input.value='';shared.pending=null;shared.section.remove();shared=null;}
    navNode()?.replaceChildren();grants={};activeFeature=null;navSignature='';saving=false;loading=false;
    if(!preserveLookup){tenant=null;adapter=null;delegated=false;ownerFeatureFence=null;merchantNameView=null;}
  }
  function revoke(error) {
    if(!revokedCodes.has(error.code))return false;
    const status=adapter?.root.querySelector('[data-line-feature-status]') || find('businessLineLoadStatus');
    const target=adapter?.root||find('businessWorkspaceStatus')||contentNode();
    const settingOnly=['MERCHANT_SETTING_FORBIDDEN','FEATURE_DISABLED'].includes(error.code);
    clear({preserveAdminNotice:settingOnly,preserveLookup:settingOnly});
    const message=error.message||'LINE 設定權限已變更，請重新確認登入與商家權限。';
    if(status){status.textContent=message;return true;}
    const alert=node('p',message);alert.setAttribute('role','alert');target?.append(alert);return true;
  }
  function mount(options) {
    if(!options?.root || typeof options.request!=='function' || !options.data?.tenant)throw Error('LINE 設定缺少商家內容。');
    const next=options.data.tenant;
    if(adapter?.root!==options.root || tenant?.id!==next.id || tenant?.slug!==next.slug)
      clear({preserveAdminNotice:Boolean(options.centralizedSharedSettings)});
    adapter={...options,business:next.slug};
    settingsApproved=next.settingsPermissions?.memberLineSettings!==false;
    const available=ownerFeatures(next.slug,Number(next.version),next.features||{});
    grants=settingsApproved?available:{};tenant=next;applyVerifiedName(next);
    if(next.status==='suspended'||next.expired){revoke({code:'BUSINESS_FORBIDDEN',message:'此商家的 LINE 設定權限尚未開放。'});return;}
    const created=render();for(const view of views.values())if(!created.has(view))update(view);lock();
  }
  const pendingOperation = () => Boolean(shared?.pending) || [...views.values()].some(v => v.pending || [...(v.routes?.values() || [])].some(r => r.pending));
  function node(tag, text, className) {
    const result = document.createElement(tag); if (text) result.textContent = text;
    if (className) result.className = className; return result;
  }
  function preserveRecoveryForAuthFailure(action,error){
    const switching=shared?.pending && !shared.pending.noticeOnly
      && tenant?.line?.adminChannelId
      && shared.pending.line?.adminChannelId!==tenant.line.adminChannelId;
    return switching && error?.code==='AUTH_INVALID'
      && ['platform.shared-login.save','platform.shared-login-notification.save'].includes(action);
  }
  function revokeForAction(action,error){
    if(action.startsWith('platform.technician.')&&['MERCHANT_SETTING_FORBIDDEN','FEATURE_DISABLED'].includes(error.code))return;
    if(!preserveRecoveryForAuthFailure(action,error))revoke(error);
  }
  async function request(action, payload = {}) {
    const epoch=generation,currentAdapter=adapter;
    if(currentAdapter){
      try{const result=await currentAdapter.request(action,payload);if(epoch!==generation)throw {stale:true};return result;}
      catch(error){if(epoch!==generation)throw {stale:true};revokeForAction(action,error);throw error;}
    }
    const native=window.NativeAdminWorkbench;
    if(native){
      try{
        const result=await native.request(action==='platform.settings.access'?'platform.native-line.get':action,payload);
        if(epoch!==generation)throw {stale:true};
        return result;
      }catch(error){
        if(epoch!==generation)throw {stale:true};
        if(error?.code==='API_RESPONSE_UNCERTAIN')error.uncertain=true;
        revokeForAction(action,error);
        throw error;
      }
    }
    const session = window.MemberAdminSession?.get();
    if (!session) {const error=Object.assign(Error('登入狀態已失效，請重新登入。'),{code:'AUTH_REQUIRED'});revoke(error);throw error;}
    const url = new URL(session.config.supabaseFunctionUrl);
    url.pathname = url.pathname.replace(/\/api\/?$/, '/platform-api');
    let response;
    try {
      response = await fetch(url.href, {method:'POST', cache:'no-store', signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json', apikey:session.config.supabasePublishableKey},
        body:JSON.stringify({action, ...payload, business:session.config.business, idToken:session.idToken})});
    } catch { throw Object.assign(Error('無法確認儲存結果，請重試相同操作。'), {uncertain:true}); }
    let body;
    try { body = await response.json(); }
    catch { throw Object.assign(Error('無法確認操作結果，請重試相同操作。'), {uncertain:true}); }
    if(epoch!==generation)throw {stale:true};
    if (!response.ok || !body.ok) {const error=Object.assign(Error(body.error?.message || '無法取得 LINE 設定。'), {code:body.error?.code,uncertain:response.status>=500});revokeForAction(action,error);throw error;}
    if(epoch!==generation)throw {stale:true};return body.data;
  }
  function noticeDraftChanged(view, route) {
    const saved=tenant?.moduleLine?.[view.feature]?.notifications?.[route.purpose];
    const mode=route.disabled.checked?'disabled':'custom';
    // The secret is deliberately write-only. A nonempty replacement is a real
    // change; an empty secret preserves the previously encrypted credential.
    if(route.token.value.trim())return true;
    if(!saved || saved.mode!==mode)return true;
    return mode==='custom' && route.channel.value.trim()!==(saved.channelId||'');
  }
  function lock() {
    for (const view of views.values()) {
      const blocked = saving || pendingOperation();
      for (const input of view.form?.querySelectorAll('input') || []) {
        input.disabled = blocked;
      }
      if (view.save) { view.save.disabled = saving || (blocked && !view.pending); view.save.textContent = view.pending ? '重試相同儲存操作' : '儲存' + view.label + '入口設定'; }
      if(view.reload)view.reload.disabled = blocked;
      for (const route of view.routes?.values() || []) {
        for (const input of route.form.querySelectorAll('input,select,button')) input.disabled = blocked;
        if (!saving && route.pending && route.save) route.save.disabled = false;
        if(route.save)route.save.textContent = route.pending ? '重試相同儲存操作' : '驗證並儲存通知設定';
      }
    }
    if(shared){
      const blocked=saving || pendingOperation();
      for(const input of shared.form.querySelectorAll('input'))input.disabled=blocked;
      shared.save.disabled=saving || (blocked && !shared.pending);
      shared.save.textContent=shared.pending?'重試相同設定儲存':views.has('booking')?'一起儲存登入與管理員通知設定':'儲存商家共用登入設定';
      if(shared.reload)shared.reload.disabled=blocked;
    }
  }
  function liffValue(value) {
    const text=value.trim();if(/^\d{5,30}-[A-Za-z0-9_-]+$/.test(text))return text;
    return /^https:\/\/liff\.line\.me\/(\d{5,30}-[A-Za-z0-9_-]+)$/.exec(text)?.[1]||null;
  }
  function normalizeEntry(view,input) {
    for(const [key,channel] of [[view.key,'memberChannelId']]){
      const liff=view.form.elements.namedItem(key),id=view.form.elements.namedItem(channel);
      if(!liff||!id)continue;
      const normalized=liffValue(liff.value);
      if(input===liff && normalized){liff.value=normalized;if(!view.dirty.has(channel)||!id.value){id.value=normalized.split('-')[0];view.derived.add(channel);}}
      id.setCustomValidity(normalized && id.value && !normalized.startsWith(id.value+'-')?'Login Channel 與 LIFF ID 不一致，請確認此入口所屬帳號。':'');
    }
  }
  function normalizeShared(input) {
    if(!shared)return;
    const liff=shared.form.elements.namedItem('adminLiffId');
    const channel=shared.form.elements.namedItem('adminChannelId');
    const normalized=liffValue(liff.value);
    if(input===liff && normalized){
      liff.value=normalized;
      if(!shared.dirty.has('adminChannelId') || !channel.value){
        channel.value=normalized.split('-')[0];
        shared.derived.add('adminChannelId');
      }
    }
    channel.setCustomValidity(normalized && channel.value && !normalized.startsWith(channel.value+'-')?'商家管理端 Login Channel 與 LIFF ID 不一致。':'');
  }
  function updateShared() {
    if(!shared || !tenant)return;
    for(const input of shared.form.querySelectorAll('input')){
      if(!shared.dirty.has(input.name) && !shared.derived.has(input.name))
        input.value=tenant.line?.[input.name] || '';
      input.required=true;
      input.readOnly=false;
    }
    normalizeShared();
    const configuredChannel=window.MemberAdminSession?.get()?.config?.adminLiffId?.split('-')[0];
    const savedChannel=tenant.line?.adminChannelId||'';
    const hasUnsaved=shared.dirty.size>0 || Boolean(views.get('booking')?.routes?.get('admin')?.dirty);
    shared.status.textContent=hasUnsaved
      ? '尚未儲存：目前顯示的是編輯中的內容，請按下方儲存按鈕，並等待系統核對成功。'
      : tenant.line?.adminChannelId && tenant.line?.adminLiffId
      ? '目前顯示已儲存的商家登入設定（資料版本 '+tenant.version+'）。修改後須按「一起儲存」並看到系統核對成功；本訊息不表示本次修改已送出。'
        +(configuredChannel && savedChannel!==configuredChannel
          ? ' 此商家 Login Channel '+savedChannel+' 與目前登入 Channel '+configuredChannel+' 不同；可修改商家 LIFF，但更換後須使用新入口重新登入。':'')
      : '尚未設定商家共用登入資料；請輸入目前環境的管理端 Login Channel 及相符 LIFF。';
    lock();
  }
  function renderShared() {
    const container=adapter?.sharedRoot||contentNode();
    if(!container||delegated)return;
    // Root manages the Login LIFF, admin Messaging Channel and recipient-login LIFF.
    // This merchant-facing view is strictly for the signed-in user's binding/test.
    if(shared){shared.section.remove();shared=null;}
    const adminRoute=views.get('booking')?.routes?.get('admin');
    if(adminRoute)adminRoute.form.hidden=true;
    container.querySelector('[data-merchant-shared-shortcut]')?.remove();
    if(adapter?.centralizedSharedSettings){
      // The selected-business account page already renders recipient binding/test
      // with renderAdminNoticeTest; don't duplicate it inside feature settings.
      container.querySelector('[data-merchant-admin-self-notice]')?.remove();
      return;
    }
    renderPersonalNotice(container);
  }
  function renderPersonalNotice(container) {
    const current=noticeTenant();
    if(!current)return;
    let panel=container.querySelector('[data-merchant-admin-self-notice]');
    if(!panel){
      panel=node('section','','business-line-settings');
      panel.dataset.merchantAdminSelfNotice='true';
      const heading=node('h2','管理員通知｜綁定與測試');
      const intro=node('p','管理端 LIFF 登入、通知 Channel 及驗證入口均由總管理員設定。本頁只提供自己的通知 LINE 綁定與傳送測試。');
      const status=node('p');status.dataset.selfNoticeStatus='true';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      const test=node('button','傳送測試給我','button button-dark');test.type='button';test.dataset.selfNoticeTest='true';
      panel.append(heading,intro,status,test);
      container.prepend(panel);
      let pending=null,testing=false;
      test.onclick=async()=>{
        if(testing||!panel.isConnected||!noticeTenant())return;
        const selected=noticeTenant(),epoch=generation;
        pending||={feature:'booking',purpose:'admin',expectedVersion:selected.version,requestId:crypto.randomUUID()};
        testing=true;test.disabled=true;test.setAttribute('aria-busy','true');status.textContent='正在傳送測試通知給目前登入的管理員…';
        try{
          await request('platform.notification-recipient.test',pending);
          if(epoch!==generation || tenant?.id!==selected.id)return;
          pending=null;status.textContent='LINE 已接受測試通知；請確認自己已綁定並收到訊息。';
        }catch(error){
          if(epoch!==generation || tenant?.id!==selected.id)return;
          if(!error.uncertain)pending=null;
          status.textContent=error.message||'測試通知失敗。';
        }finally{
          testing=false;test.removeAttribute('aria-busy');
          if(epoch===generation&&panel.isConnected){
            const latest=noticeTenant();
            const route=latest?.moduleLine?.booking?.notifications?.admin;
            test.disabled=latest?.features?.booking!==true||route?.mode!=='custom';
            test.dataset.selfNoticeRetry=String(Boolean(pending));
            test.textContent=pending?'重試相同測試操作':'傳送測試給我';
          }
        }
      };
    }
    const route=current.moduleLine?.booking?.notifications?.admin;
    const ready=current.features?.booking===true&&route?.mode==='custom'&&/^[0-9]{5,30}$/.test(route.channelId||'');
    const testButton=panel.querySelector('[data-self-notice-test]');
    const inFlight=testButton.getAttribute('aria-busy')==='true';
    testButton.disabled=!ready||inFlight;
    const status=panel.querySelector('[data-self-notice-status]');
    if(!ready){
      status.textContent=current.features?.booking!==true?'此商家尚未核准預約通知。'
        :route?.mode==='disabled'?'總管理員已停用此商家的管理員通知。'
        :'總管理員尚未完成此商家的通知 Channel 設定。';
      window.MerchantNotificationRecipients?.clear?.();
      return;
    }
    if(!inFlight&&testButton.dataset.selfNoticeRetry!=='true')
      status.textContent='管理員通知 Channel 已由總管理員設定。請先綁定自己的通知 LINE，再傳送測試。';
    window.MerchantNotificationRecipients?.mount?.({root:panel,tenant:current,request});
  }
  function addField(form, key, labelText, secret = false) {
    const label = node('label', labelText), input = node('input');
    input.name = key; input.id = form.id + '-' + key; input.maxLength = key === 'channelAccessToken' ? 4000 : 100;
    input.type = secret ? 'password' : 'text'; input.autocomplete = secret ? 'new-password' : 'off';
    input.spellcheck = false;
    input.pattern = key === 'channelSecret' ? '[a-fA-F0-9]{32}' : key.endsWith('ChannelId') ? '[0-9]{5,30}' : key.endsWith('LiffId') ? '[0-9]{5,30}-(?:[A-Za-z0-9_]|-)+' : '.*';
    const help = node('small', key.endsWith('LiffId') ? 'LINE Developers → LINE Login Channel → LIFF → LIFF ID。Endpoint URL 請使用本區塊下方的完整網址。'
      : key === 'channelAccessToken' ? 'Messaging API Channel → Messaging API → Channel access token (long-lived)。留空保留已存憑證。'
      : key === 'channelSecret' ? 'Messaging API Channel → Basic settings → Channel secret。與 token 一起更新，儲存後不回填。'
      : 'LINE Developers → ' + (key === 'messagingChannelId' ? 'Messaging API' : 'LINE Login') + ' Channel → Basic settings → Channel ID。');
    help.id = input.id + '-help'; input.setAttribute('aria-describedby', help.id);
    label.append(input, help); form.append(label); return input;
  }
  function update(view, reset = false) {
    if (!tenant || view.technician) return;
    for (const [purpose, route] of view.routes || []) {
      const saved = tenant.moduleLine?.[view.feature]?.notifications?.[purpose];
      if (!route.dirty && !route.pending) {
        route.disabled.checked = saved?.mode === 'disabled';
        route.channel.value = saved?.mode === 'custom' ? (saved.channelId || '') :
          (tenant.moduleLine?.[view.feature]?.line?.messagingChannelId || tenant.line?.messagingChannelId || '');
        route.token.value = '';
      }
      route.fields.hidden = false; // Keep the configured Channel visible even when notifications are disabled.
      route.channel.required = !route.disabled.checked;
      route.token.required = !route.disabled.checked && !(saved?.mode === 'custom' && saved.channelId === route.channel.value);
      route.summary.textContent = saved?.mode === 'disabled' ? '已停用：此用途不發送通知。'
        : saved?.mode === 'custom' ? '已驗證獨立 Channel ' + saved.channelId + '；Token 已加密保存。'
        : (tenant.moduleLine?.[view.feature]?.credentialsConfigured || tenant.credentialsConfigured) ? '原設定沿用本功能官方帳號。要更換通知帳號，請輸入 Channel ID 及完整 Token。' : '尚未設定通知官方帳號，請輸入 Channel ID 及完整 Token。';
    }
    if (view.form) for (const input of view.form.querySelectorAll('input')) {
      if (reset || (!view.dirty.has(input.name)&&!view.derived.has(input.name))) input.value = {...tenant.line,...tenant.moduleLine?.[view.feature]?.line}[input.name] || '';
      input.required = input.name !== 'messagingChannelId';
      input.disabled = false;
    }
    if(view.form)normalizeEntry(view);
    if(view.entryState){const current={...tenant.line,...tenant.moduleLine?.[view.feature]?.line};view.entryState.textContent=current[view.key]?'入口設定已儲存；實際 LINE 登入仍需驗收。':'尚未設定入口：先貼上此功能的 LIFF ID 或 LINE 入口網址。';}
    view.links.replaceChildren();
    if (!view.path) { view.links.textContent = '此管理功能不需要額外 LINE 用戶端入口。'; return; }
    if(tenant.features?.[view.feature]!==true && canConfigureLine(view.feature,tenant)){
      view.links.textContent='此功能尚未開通。設定可先儲存，但不會開放用戶端入口或發送通知。';
      return;
    }
    const endpoint = new URL('/' + view.path + '/', location.origin);
    endpoint.searchParams.set('business', tenant.slug);
    const a = node('a', '開啟' + view.label + '用戶端', 'button button-outline');
    a.href = endpoint.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.dataset.featureClient = view.feature;
    const code = node('code', endpoint.href); code.dataset.featureEndpoint = view.feature;
    const copy = node('button', '複製用戶端連結', 'button button-outline'); copy.type = 'button';
    copy.onclick = async () => { try { await navigator.clipboard.writeText(endpoint.href); view.status.textContent = '已複製' + view.label + '用戶端連結。'; } catch { view.status.textContent = '請複製下方的完整網址。'; } };
    const actions = node('div', '', 'business-client-actions');
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', view.label + '用戶端快捷操作');
    actions.append(a, copy);
    const currentLine = {...tenant.line,...tenant.moduleLine?.[view.feature]?.line};
    const id = currentLine[view.key];
    if (id?.startsWith(currentLine.memberChannelId+'-') && /^\d{5,30}-[A-Za-z0-9_-]+$/.test(id || '')) {
      const liff = node('a', '開啟已儲存的 LINE 入口', 'button business-client-line-link');
      // Preserve the tenant in the LINE entry: the shared global config intentionally has no feature LIFF IDs.
      const lineEntry = new URL('https://liff.line.me/' + id + '/');
      lineEntry.searchParams.set('business', tenant.slug);
      liff.href = lineEntry.href;
      liff.target = '_blank'; liff.rel = 'noopener noreferrer'; actions.append(liff);
    }
    view.links.append(actions, node('p', 'LIFF Endpoint URL（含商家代碼）'), code);
  }
  async function saveShared(event) {
    event.preventDefault();
    const epoch=generation;
    if(saving || (!shared?.pending && pendingOperation()) || !tenant || !shared)return;
    const adminRoute=views.get('booking')?.routes?.get('admin');
    if(!shared.pending){
      normalizeShared();
      const line={adminChannelId:shared.form.elements.adminChannelId.value.trim(),
        adminLiffId:shared.form.elements.adminLiffId.value.trim()};
      const changed=tenant.line?.adminChannelId!==line.adminChannelId
        || tenant.line?.adminLiffId!==line.adminLiffId;
      // Existing merchants may have a historical Login Channel that differs
      // from the deployment-pinned verifier. A notice-only edit must not force
      // them to migrate or rewrite their sign-in identity.
      if(changed && !validForm(shared.form)){
        shared.status.textContent='登入資料的格式或對應入口不正確；尚未送出，原有設定不變。';
        return;
      }
      if(adminRoute?.dirty && !validForm(adminRoute.form)){
        shared.status.textContent='管理員通知的 Channel ID 或 Token 尚未填寫正確；尚未送出，原有設定不變。';
        adminRoute.status.textContent=shared.status.textContent;
        return;
      }
      if(!changed && !adminRoute?.dirty){
        const refreshed=await load(true);
        if(refreshed && epoch===generation && shared)
          shared.status.textContent='未偵測到設定異動；已重新載入目前儲存的資料，沒有變更設定。';
        return;
      }
      if(changed && !window.confirm('確定修改此商家的管理端 LINE Login Channel／LIFF？儲存後請使用新 LIFF 重新登入驗證。若新 LINE Login Channel 位於不同 Provider，LINE User ID 可能不同，原帳號將無法直接通過管理員驗證；請先確認 Provider 與 Endpoint URL。原管理端入口保留作為回復設定的途徑。'))return;
      const notice=adminRoute?.dirty?{
        mode:adminRoute.disabled.checked?'disabled':'custom',
        messagingChannelId:adminRoute.disabled.checked?'':adminRoute.channel.value.trim(),
        channelAccessToken:adminRoute.disabled.checked?'':adminRoute.token.value.trim()
      }:null;
      shared.pending={expectedVersion:tenant.version,requestId:crypto.randomUUID(),line,
        noticeOnly:!changed && Boolean(notice),...(notice?{notification:notice}:{})};
    }
    saving=true;lock();shared.status.textContent='正在驗證並儲存設定…';
    try{
      const saved=shared.pending;
      const combined=Boolean(saved.notification);
      const noticeOnly=saved.noticeOnly===true;
      const action=noticeOnly?'platform.notifications.save':combined?'platform.shared-login-notification.save':'platform.shared-login.save';
      const payload=noticeOnly?{
        feature:'booking',purpose:'admin',mode:saved.notification.mode,
        messagingChannelId:saved.notification.messagingChannelId,
        channelAccessToken:saved.notification.channelAccessToken,
        expectedVersion:saved.expectedVersion,requestId:saved.requestId
      }:saved;
      const writeResult=await request(action,payload);
      // When an owner authenticated through merchant Channel A switches to B,
      // A can no longer authenticate the mandatory bootstrap readback. The
      // atomic write response is authoritative for persistence, but it is not
      // an independent re-login verification. Require a new LIFF session next.
      const channelSwitched=!noticeOnly&&Boolean(tenant.line?.adminChannelId)&&saved.line.adminChannelId!==tenant.line.adminChannelId;
      const result=channelSwitched?writeResult:await request('platform.application.bootstrap');
      const latest=result?.tenant;
      const route=latest?.moduleLine?.booking?.notifications?.admin;
      if(!latest || latest.slug!==tenant.slug
        || latest.line?.adminChannelId!==saved.line.adminChannelId
        || latest.line?.adminLiffId!==saved.line.adminLiffId
        || (combined && (route?.mode!==saved.notification.mode
          || (saved.notification.mode==='custom' && route?.channelId!==saved.notification.messagingChannelId))))
        throw Object.assign(Error('重新核對的資料與剛才儲存的設定不一致；請重試相同操作，避免覆蓋資料。'),{uncertain:true});
      tenant=latest;shared.pending=null;shared.dirty.clear();shared.derived.clear();
      window.MerchantNotificationRecipients?.mount?.({root:shared.section,tenant,request});
      window.MerchantNotificationRecipients?.refresh?.();
      if(combined && adminRoute){
        adminRoute.dirty=false;adminRoute.token.value='';
        adminRoute.status.textContent=noticeOnly
          ? '管理員通知設定已儲存並由系統核對；既有管理端登入資料未變更。'
          : '管理員通知設定已與 LIFF 一起儲存，並由系統核對。';
      }
      adapter?.onUpdate?.(tenant);
      for(const view of views.values())update(view);
      updateShared();
      if(channelSwitched){
        shared.status.textContent='管理端 Login Channel／LIFF 設定已儲存。本次尚未透過新入口再次確認；請使用新 LIFF 重新登入並確認設定。若新 Channel 無法識別原管理員，請用原管理端入口回復。';
        const newLiff=new URL('https://liff.line.me/'+saved.line.adminLiffId+'/');
        newLiff.searchParams.set('business',tenant.slug);
        const next=node('a','以新 LIFF 重新登入');next.href=newLiff.href;next.target='_blank';next.rel='noopener noreferrer';
        const recovery=new URL(window.location.href);
        recovery.searchParams.set('business',tenant.slug);recovery.searchParams.set('legacyAdminLogin','1');
        for(const key of ['code','state','liff.state','liffClientId'])recovery.searchParams.delete(key);
        const old=node('a','使用原 Channel 回復設定');old.href=recovery.href;
        shared.status.append(document.createTextNode(' '),next,document.createTextNode('；'),old);
      }else{
        shared.status.textContent='設定已儲存並核對最新設定。'+(saved.line.adminLiffId!==window.MemberAdminSession?.get()?.config?.adminLiffId ? ' 請透過新的商家管理端 LIFF 重新登入；若登入失敗，請在原管理端入口網址加上 legacyAdminLogin=1，以原 Channel 登入後回復設定。' : '')+' 管理員通知仍依所選 Messaging API Channel 發送。';
      }
    }catch(error){
      if(epoch!==generation)return;
      const explanation=error.uncertain
        ? '儲存結果尚未確認，請重試同一操作。'
        : shared?.pending?.noticeOnly
          ? '管理員通知儲存被拒絕；既有登入資料未變更。'
          : '儲存被拒絕，登入與管理員通知設定均未更新。';
      const channelAdvice=error.code==='LINE_CHANNEL_IN_USE'
        ? ' 這組 LINE 設定已屬於其他商家。管理員通知可以共用，但登入、會員通知及接收訊息的設定仍須使用本商家已授權的 LINE Channel；請確認填寫資料及商家授權。'
        : '';
      shared.status.textContent=explanation+' '+error.message+channelAdvice;
      if(adminRoute)adminRoute.status.textContent=shared.status.textContent;
      const attemptedSwitch=shared.pending && !shared.pending.noticeOnly
        && tenant.line?.adminChannelId && shared.pending.line?.adminChannelId!==tenant.line.adminChannelId;
      // An A -> B write can commit while its response is lost. Once the
      // database selects B, A's token may fail before replay reaches SQL.
      // Preserve BOTH recovery routes without claiming the write succeeded.
      const needsRecovery=attemptedSwitch && (error.uncertain || error.code==='AUTH_INVALID');
      if(needsRecovery){
        const candidate=shared.pending.line.adminLiffId;
        shared.status.textContent+=' 此次變更可能已寫入，但尚未確認。請先透過新 LIFF 驗證；若無法登入，使用原 Channel 回復設定。';
        const next=node('a','用新 LIFF 驗證設定');
        const nextUrl=new URL('https://liff.line.me/'+candidate+'/');
        nextUrl.searchParams.set('business',tenant.slug);
        next.href=nextUrl.href;next.target='_blank';next.rel='noopener noreferrer';
        const old=node('a','使用原 Channel 回復設定');
        const recovery=new URL(window.location.href);recovery.searchParams.set('business',tenant.slug);
        recovery.searchParams.set('legacyAdminLogin','1');
        for(const key of ['code','state','liff.state','liffClientId'])recovery.searchParams.delete(key);
        old.href=recovery.href;
        shared.status.append(document.createTextNode(' '),next,document.createTextNode('；'),old);
      }
      if(!error.uncertain&&!needsRecovery)shared.pending=null;
      if(['BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_NOT_STARTED','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code)&&!needsRecovery)clear();
      if(error.code==='PLATFORM_CONFLICT' && shared)
        shared.status.textContent+=' 請載入最新共用設定再重試。';
    }finally{if(epoch===generation){saving=false;lock();}}
  }
  async function saveEntry(view, event) {
    event.preventDefault();
    const epoch=generation;
    if (saving || (!view.pending && pendingOperation()) || !tenant || grants[view.feature] !== true || !canConfigureLine(view.feature,tenant)) return;
    if (!view.pending) {
      // Root admin Login and notification credentials are assigned separately.
      // A granted member feature LIFF is valid before that configuration exists.
      normalizeEntry(view);
      if(!validForm(view.form))return;
      const line = {...tenant.line,...tenant.moduleLine?.[view.feature]?.line};
      // Merge only this form's edited fields into the last server snapshot.
      // Other modules' unsaved drafts never enter this request.
      for (const input of view.form.querySelectorAll('input'))
        if (view.dirty.has(input.name) || view.derived.has(input.name) || !line[input.name]) line[input.name] = input.value.trim();
      // Never carry any root-controlled admin Login/LIFF edits from a merchant form.
      // Preserve stored legacy module secrets; LINE entry only edits identity and LIFF.
      view.pending = {feature:view.feature, expectedVersion:tenant.version, requestId:crypto.randomUUID(), line,
        credentials:{channelAccessToken:'',channelSecret:''}};
    }
    saving = true; lock(); view.status.textContent = '正在儲存' + view.label + ' LINE 設定…';
    try {
      const result = await request('platform.line.save', view.pending);
      tenant = result.tenant; view.pending = null; view.dirty.clear();view.derived.clear();
      adapter?.onUpdate?.(tenant);
      for (const v of views.values()) update(v, v === view);
      updateShared();
      view.status.textContent = view.label + ' LINE 設定已儲存，其他功能的 Channel、LIFF 與憑證均維持原設定。';
    } catch (error) {
      if(epoch!==generation)return;
      view.status.textContent = error.message;
      if(shared)shared.status.textContent=error.message;
      if (!error.uncertain) view.pending = null;
      if (['FEATURE_DISABLED','TENANT_SUSPENDED','PLATFORM_APPLICATION_NOT_APPROVED','BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_NOT_STARTED','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code)) {
        clear();
      }
      if (error.code === 'PLATFORM_CONFLICT') view.status.textContent += ' 請先載入最新設定，再確認本區塊內容後儲存。';
    } finally { if(epoch===generation){saving = false; lock();} }
  }
  async function saveNotification(view, route, event) {
    event.preventDefault();
    const epoch=generation;
    if (saving || (!route.pending && pendingOperation()) || !tenant || grants[view.feature] !== true) return;
    if (!route.pending) {
      if (!validForm(route.form)) return;
      route.pending = {feature:view.feature,purpose:route.purpose,mode:route.disabled.checked?'disabled':'custom',expectedVersion:tenant.version,
        requestId:crypto.randomUUID(),messagingChannelId:route.disabled.checked?'':route.channel.value.trim(),
        channelAccessToken:route.disabled.checked?'':route.token.value.trim()};
    }
    saving = true; lock(); route.status.textContent = '正在驗證並儲存通知設定…';
    try {
      const result = await request('platform.notifications.save',route.pending);
      tenant = result.tenant; route.pending = null; route.dirty = false; route.token.value = '';adapter?.onUpdate?.(tenant);
      for (const v of views.values()) update(v);
      route.status.textContent = '通知設定已儲存。';
    } catch (error) {
      if(epoch!==generation)return;
      route.status.textContent = error.message;
      if (!error.uncertain) route.pending = null;
      if (error.code === 'PLATFORM_CONFLICT') route.status.textContent += ' 請載入最新設定後重試。';
      if (['FEATURE_DISABLED','TENANT_SUSPENDED','BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_NOT_STARTED','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code)) {
        clear();
      }
    } finally { if(epoch===generation){saving = false; lock();} }
  }
  function notificationForms(view) {
    view.routes = new Map();
    if (!view.path) return;
    if (view.feature === 'calendar') return; // There is no calendar push event yet.
    const details = node('details'); details.open=true;details.append(node('summary','本功能通知接收用途（需要時設定）'));
    const purposeHelp = {membership:'會員加入與權益',points:'集點與兌換',events:'活動與票券',booking:'預約狀態'}[view.feature];
    details.append(node('p',purposeHelp + '通知請直接輸入 LINE 官方帳號 Messaging API Channel ID 與完整 Channel access token。官方帳號與登入 Channel 須屬於相同 LINE Provider；預約管理通知僅送給商家已授權管理員。'));
    // Booking admin notification Channel/Token are owned by platform root;
    // never instantiate a hidden editable credential form in a merchant DOM.
    const purpose='member';
    const form = node('form'); form.noValidate=true;form.id = domId('notification-' + view.feature + '-' + purpose);
    form.append(node('h3','會員接收通知'));
    const disabledLabel=node('label');disabledLabel.className='business-notification-toggle';const disabled=node('input');disabled.type='checkbox';disabled.name='notificationDisabled';
    disabledLabel.append(disabled,node('span','停用此用途通知'));form.append(disabledLabel);
    const fields=node('div','','business-line-fields');fields.id=form.id+'-fields';
    const channel=addField(fields,'messagingChannelId','LINE 官方帳號 Messaging API Channel ID');
    const token=addField(fields,'channelAccessToken','LINE 官方帳號 Channel access token（long-lived）',true);
    token.nextElementSibling.textContent='Messaging API → Channel access token (long-lived)。已儲存 Token 不會回填；新增、啟用或更換帳號時請輸入完整 Token。';
    form.append(fields);
    const summary=node('p'),status=node('p'); status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const save=node('button','驗證並儲存通知設定','button button-outline');save.type='submit';
    const route={purpose,form,disabled,channel,token,fields,summary,status,save,dirty:false,pending:null};
    form.append(summary,save,status);
    form.addEventListener('submit',event=>void saveNotification(view,route,event));
    form.addEventListener('input',()=>{
      channel.required=!disabled.checked;
      const saved=tenant?.moduleLine?.[view.feature]?.notifications?.[purpose];
      token.required=!disabled.checked && !(saved?.mode==='custom' && saved.channelId===channel.value.trim());
      if(disabled.checked)token.value='';
      route.dirty=noticeDraftChanged(view,route);
      status.textContent=route.dirty?'本用途有尚未儲存的設定，請先儲存。':'';
      lock();
    });
    view.routes.set(purpose,route);details.append(form);
    view.section.append(details);
  }
  function selectFeature(feature) {
    activeFeature = views.has(feature) ? feature : views.keys().next().value || null;
    for (const [name, view] of views) {
      const selected = name === activeFeature;
      view.section.hidden = !selected;
      if(selected)void view.technician?.load();
      const button = find(domId('businessLineFeatureTab-' + name));
      if (button) {button.setAttribute('aria-selected',String(selected));button.tabIndex = selected ? 0 : -1;}
    }
    adapter?.onSelect?.(activeFeature);
  }
  function renderNav() {
    const nav = navNode();
    if (!nav) return;
    const featureLabel=(feature,view)=>{
      const enabled=feature==='technician'?
        tenant?.features?.booking===true&&tenant?.features?.technician!==false:tenant?.features?.[feature]===true;
      return nativeFeaturePreparation()&&!enabled?view.label+'（未啟用）':view.label;
    };
    const signature = [...views.entries()].map(([feature,view])=>feature+':'+featureLabel(feature,view)).join('|');
    if (signature !== navSignature) {
      navSignature = signature;
      nav.replaceChildren();
      for (const [feature, view] of views) {
        const button = node('button',featureLabel(feature,view));
        button.id=domId('businessLineFeatureTab-'+feature);button.type='button';button.setAttribute('role','tab');
        button.setAttribute('aria-controls',view.section.id);
        button.onclick=()=>selectFeature(feature);
        button.addEventListener('keydown',event=>{
          if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
          const available=[...nav.querySelectorAll('[role="tab"]')].filter(tab=>!tab.hidden&&!tab.disabled);
          const index=available.indexOf(button);if(index<0||!available.length)return;
          event.preventDefault();
          const next=event.key==='Home'?0:event.key==='End'?available.length-1:(index+(event.key==='ArrowRight'?1:-1)+available.length)%available.length;
          available[next].click();available[next].focus();
        });
        nav.append(button);
      }
    }
    selectFeature(activeFeature);
  }
  function render() {
    const created=new Set(),container = contentNode();
    if (!container) return created;
    for (const [feature, [panelName, label, path, key]] of Object.entries(modules)) {
      const required = feature==='technician' ? 'booking' : feature;
      const technicianOpen=tenant?.features?.booking===true&&tenant.features.technician!==false&&grants.technician!==false;
      const stageTechnician=feature==='technician'&&!technicianOpen&&nativeTechnicianPreparation()&&canConfigureLine('booking',tenant);
      const allowed = settingsApproved && grants[required] === true
        && (feature==='technician'?Boolean(window.TechnicianPortalAdmin)&&(technicianOpen||stageTechnician):canConfigureLine(feature,tenant));
      if (!allowed || !path) { if(views.has(feature))discard(views.get(feature)); views.delete(feature); continue; }
      const existing=views.get(feature);
      if(existing&&feature==='technician'&&existing.stageTechnician!==stageTechnician){discard(existing);views.delete(feature);}
      if (views.has(feature)) continue;
      const section = node('section', '', 'business-line-settings'); section.dataset.businessLineFeature = feature;
      section.id=domId('businessLineSection-'+feature);section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',domId('businessLineFeatureTab-'+feature));
      section.append(node('h2', label + '｜LINE 設定'));
      const merchantName=node('strong',merchantNameView?.name||tenant.name||tenant.slug);
      merchantName.dataset.lineMerchantName='true';
      const merchantLabel=node('p','商家：','business-line-merchant');merchantLabel.append(merchantName);section.append(merchantLabel);
      section.append(node('p', featureGuides[feature]),notificationGuide(feature));
      const status = node('p'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
      const view = {feature, label, path, key, section, status, merchantName, dirty:new Set(),derived:new Set(), links:node('div','','business-client-links')};
      if(feature==='technician'){
        view.stageTechnician=stageTechnician;
        container.append(section); views.set(feature,view);created.add(view);
        view.technician=window.TechnicianPortalAdmin.mount(section,{mode:'line',business:tenant.slug,request});
        continue;
      }
      const reload = node('button','載入最新 LINE 設定','button button-outline'); reload.type = 'button'; view.reload = reload;
      reload.onclick = () => void load(true, view);
      if (path) {
        const form = node('form'); form.noValidate=true;form.id = domId('businessLine-' + feature); view.form = form;
        const entryState=node('p','','business-line-summary');view.entryState=entryState;form.append(entryState);
        addField(form, key, '1. 貼上' + label + ' LIFF ID 或 LINE 入口網址');
        addField(form,'memberChannelId',label+'會員 Login Channel ID');
        const button = node('button','儲存' + label + '入口設定','button button-dark'); button.type='submit'; view.save=button;
        form.append(button); form.addEventListener('submit', event => void saveEntry(view,event));
        form.addEventListener('input', event => { view.dirty.add(event.target.name);view.derived.delete(event.target.name);normalizeEntry(view,event.target);status.textContent = '本區塊有尚未儲存的設定。'; lock(); });
        section.append(form);
      }
      section.append(status); notificationForms(view);
      section.append(view.links, reload); container.append(section); views.set(feature,view);created.add(view);update(view);
    }
    renderShared();renderNav();
    const status=adapter?.root.querySelector('[data-line-feature-status]') || find('businessLineLoadStatus');
    if(tenant && status)status.textContent=!settingsApproved?'此帳號尚未取得會員端 LINE 設定權限。'
      :views.size?'':'目前沒有核准可設定 LINE 的會員端功能。';
    return created;
  }
  async function load(force = false, source = null) {
    if (loading || saving || pendingOperation()) return false;
    const epoch=generation,business=adapter?.business||window.MemberAdminSession?.get()?.config.business;if(!business)return;
    loading = true;
    try {
      const result = await request('platform.settings.access');
      if (!result.tenant || result.tenant.slug !== business || result.tenant.status!=='active' || result.tenant.expired)
        throw Object.assign(Error('此商家的 LINE 設定權限尚未開放。'),{code:'BUSINESS_FORBIDDEN'});
      const priorVersion=Number(tenant?.version),serverVersion=Number(result.tenant.version);
      settingsApproved=result.permissions?.memberLineSettings===true;
      delegated=result.authorization==='platform-root'||result.owner!==true;
      if(delegated)ownerFeatureFence=null;
      grants=!settingsApproved?{}:delegated?{...result.tenant.features}
        :ownerFeatures(business,serverVersion,result.tenant.features||{});
      tenant={...(tenant&&serverVersion<priorVersion?tenant:result.tenant),settingsPermissions:result.permissions};
      applyVerifiedName(result.tenant);
      if(settingsApproved && result.authorization==='platform-root' && nativeFeaturePreparation())
        for(const key of Object.keys(modules))if(key!=='technician' && canConfigureLine(key,tenant))grants[key]=true;
      if(!adapter){
        window.BusinessWorkspace?.setLineSettingsAccess?.(business,
          settingsApproved&&Object.keys(modules).some(key=>grants[key]===true));
        // Recipient binding/test is not a member-facing configuration right.
        syncAdminNoticeShortcut(business,result.owner===true);
        personalNotice=delegated&&observedBooking!==false&&result.personalBookingNotice?result.personalBookingNotice:null;
        syncDelegatedNotice();
      }
      if(force && !source){
        shared?.dirty.clear();shared?.derived.clear();
        const notice=views.get('booking')?.routes?.get('admin');
        if(notice){notice.dirty=false;notice.token.value='';}
      }
      const created=render();
      updateShared();
      for (const view of views.values()) {
        if (force && view === source) {view.dirty.clear();view.derived.clear();}
        if(!created.has(view)||force&&view===source)update(view, force && view === source);
      }
      if(source)source.status.textContent='已載入本區塊最新 LINE 設定，請確認後再儲存。';
      return true;
    } catch (error) {
      if(epoch!==generation)return;
      if(revoke(error))return false;
      let status=find('businessLineLoadStatus');
      if(!status){status=node('p');status.id='businessLineLoadStatus';status.setAttribute('role','alert');document.getElementById('businessWorkspaceStatus')?.append(status);}
      status.textContent=error.message;
      if(source)source.status.textContent=error.message;
      return false;
    } finally { if(epoch===generation)loading=false; }
  }
  function apply(data) {
    if(tenant && data.business?.slug && data.business.slug!==tenant.slug)clear();
    // Operational grants and configuration grants are separate for invited
    // admins. For the owner only, runtime exposes the tenant’s own enabled
    // features: apply revocations immediately, but never grant from this path.
    const scope=data.business?.slug||window.MemberAdminSession?.get()?.config.business;
    const priorBooking=observedBooking;
    if(!adapter&&data.features&&scope)observedBooking=data.features.booking===true;
    if(!tenant&&!adapter)return load();
    // Ordinary admin's existing same-tenant realtime bootstrap carries the
    // name but not its version; re-read authorized settings only on mismatch.
    // Never overwrite the verified display with an unversioned event.
    if(!adapter && scope===tenant?.slug && settingsApproved && typeof data.business?.name==='string'
      && data.business.name!==merchantNameView?.name)void load();
    if(!adapter&&delegated&&scope===tenant?.slug&&observedBooking!==priorBooking){
      if(observedBooking===false){personalNotice=null;clearDelegatedNotice();}
      else if(observedBooking===true)void load();
    }
    if(!adapter&&!delegated&&scope===tenant?.slug&&data.features){
      const tightened=ownerFeatures(scope,Number(tenant.version),data.features);
      if(settingsApproved&&JSON.stringify(tightened)!==JSON.stringify(grants)){
        grants=tightened;render();
        window.BusinessWorkspace?.setLineSettingsAccess?.(scope,Object.keys(modules).some(key=>grants[key]===true));
      }
    }
  }
  window.addEventListener('member-admin-ready', () => void load());
  // Legacy /admin/ has no merchant-side heartbeat. Revalidate on resumed use
  // rather than inventing another polling interval.
  const refreshOnResume = () => {
    if (!document.hidden && (tenant || adapter)) void load();
  };
  window.addEventListener('focus', refreshOnResume);
  window.addEventListener('online', refreshOnResume);
  document.addEventListener('visibilitychange', refreshOnResume);
  const hasUnsaved=()=>Boolean(shared?.dirty.size || shared?.pending || pendingOperation()
    || [...views.values()].some(view=>view.technician?.hasUnsaved() || view.dirty.size>0 || view.derived.size>0
      || [...(view.routes?.values()||[])].some(route=>route.dirty)));
  window.BusinessLineSettings = Object.freeze({apply,applyVerifiedName,select:selectFeature,mount,clear,hasUnsaved});
})();
