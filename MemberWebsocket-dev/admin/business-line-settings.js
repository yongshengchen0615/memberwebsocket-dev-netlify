(() => {
  'use strict';
  const modules = {
    membership: ['members', '會員卡', 'member', 'memberLiffId'],
    points: ['cards', '集點卡', 'points', 'pointsLiffId'],
    events: ['events', '活動票券', 'event', 'eventLiffId'],
    calendar: ['calendar', '活動日曆', 'calendar', 'calendarLiffId'],
    booking: ['booking', '預約', 'booking', 'bookingLiffId'],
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
  };
  let grants = {}, tenant = null, loading = false, saving = false, activeFeature = null, navSignature = '';
  let adapter = null, generation = 0, shared = null;
  const views = new Map();
  const revokedCodes=new Set(['AUTH_REQUIRED','AUTH_INVALID','TENANT_REAUTH_REQUIRED','TENANT_EXPIRED','TENANT_SUSPENDED','FEATURE_DISABLED','BUSINESS_FORBIDDEN','PLATFORM_APPLICATION_NOT_APPROVED','PLATFORM_APPLICATION_NOT_FOUND','PLATFORM_QUALIFICATION_REQUIRED','PLATFORM_QUALIFICATION_SUSPENDED']);
  const find = id => adapter?.root.querySelector('#' + id) || (!adapter ? document.getElementById(id) : null);
  const navNode = () => adapter ? adapter.root.querySelector('[data-line-feature-nav]') : find('businessLineFeatureNav');
  const contentNode = () => adapter ? adapter.root.querySelector('[data-line-feature-content]') : find('businessLineFeatureContent');
  const domId = id => (adapter ? 'merchant-' : '') + id;
  function discard(view) {
    for(const input of view.section.querySelectorAll('input'))input.value='';
    view.pending=null;view.dirty.clear();
    for(const route of view.routes?.values()||[]){for(const input of route.form.querySelectorAll('input'))if(input.type!=='checkbox')input.value='';route.pending=null;route.testPending=null;route.dirty=false;}
    view.section.remove();
  }
  function clear() {
    generation++;
    for(const view of views.values())discard(view);views.clear();
    if(shared){for(const input of shared.form.querySelectorAll('input'))input.value='';shared.pending=null;shared.section.remove();shared=null;}
    document.querySelector('[data-merchant-shared-shortcut]')?.remove();
    navNode()?.replaceChildren();tenant=null;grants={};activeFeature=null;navSignature='';saving=false;loading=false;adapter=null;
  }
  function revoke(error) {
    if(!revokedCodes.has(error.code))return false;
    const target=adapter?.root||find('businessWorkspaceStatus')||contentNode();clear();
    const alert=node('p',error.message||'LINE 設定權限已變更，請重新確認登入與商家權限。');alert.setAttribute('role','alert');target?.append(alert);return true;
  }
  function mount(options) {
    if(!options?.root || typeof options.request!=='function' || !options.data?.tenant)throw Error('LINE 設定缺少商家內容。');
    const next=options.data.tenant;
    if(adapter?.root!==options.root || tenant?.id!==next.id || tenant?.slug!==next.slug || Object.keys(grants).some(key=>grants[key]===true&&next.features?.[key]!==true))clear();
    adapter={...options,business:next.slug};grants={...next.features};tenant=next;
    if(next.status==='suspended'||next.expired){revoke({code:'BUSINESS_FORBIDDEN',message:'此商家的 LINE 設定權限尚未開放。'});return;}
    const created=render();for(const view of views.values())if(!created.has(view))update(view);lock();
  }
  const pendingOperation = () => Boolean(shared?.pending) || [...views.values()].some(v => v.pending || [...(v.routes?.values() || [])].some(r => r.pending || r.testPending));
  function node(tag, text, className) {
    const result = document.createElement(tag); if (text) result.textContent = text;
    if (className) result.className = className; return result;
  }
  async function request(action, payload = {}) {
    const epoch=generation,currentAdapter=adapter;
    if(currentAdapter){
      try{const result=await currentAdapter.request(action,payload);if(epoch!==generation)throw {stale:true};return result;}
      catch(error){if(epoch!==generation)throw {stale:true};revoke(error);throw error;}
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
    catch { throw Object.assign(Error('無法確認伺服器回應，請重試相同操作。'), {uncertain:true}); }
    if(epoch!==generation)throw {stale:true};
    if (!response.ok || !body.ok) {const error=Object.assign(Error(body.error?.message || '無法取得 LINE 設定。'), {code:body.error?.code,uncertain:response.status>=500});revoke(error);throw error;}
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
      view.reload.disabled = blocked;
      if(view.webhook){
        view.webhook.refresh.disabled=blocked;
        view.webhook.check.disabled=blocked || view.dirty.size>0;
        view.webhook.copy.disabled=blocked || !view.webhook.endpoint.value;
      }
      for (const route of view.routes?.values() || []) {
        for (const input of route.form.querySelectorAll('input,select,button')) input.disabled = blocked;
        if (!saving && route.pending && route.save) route.save.disabled = false;
        const saved=tenant?.moduleLine?.[view.feature]?.notifications?.[route.purpose];
        route.test.disabled = blocked || route.dirty || saved?.mode === 'disabled';
        route.test.title = route.dirty ? (route.purpose === 'admin' ? '請先按「一起儲存登入與管理員通知設定」，確認儲存成功後再傳送測試。' : '請先儲存本用途通知設定後再傳送測試。') : '';
        if (!saving && route.testPending) route.test.disabled = false;
        route.test.textContent = route.testPending ? '重試相同測試操作' : '傳送測試給我';
        if(route.save)route.save.textContent = route.pending ? '重試相同儲存操作' : '驗證並儲存通知設定';
      }
    }
    if(shared){
      const blocked=saving || pendingOperation();
      for(const input of shared.form.querySelectorAll('input'))input.disabled=blocked;
      shared.save.disabled=saving || (blocked && !shared.pending);
      shared.save.textContent=shared.pending?'重試相同設定儲存':'一起儲存登入與管理員通知設定';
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
    shared.status.textContent=tenant.line?.adminChannelId && tenant.line?.adminLiffId
      ? '目前顯示伺服器已儲存的商家登入設定（資料版本 '+tenant.version+'）。修改後須按「一起儲存」並看到伺服器核對成功；本訊息不表示本次修改已送出。'
        +(configuredChannel && savedChannel!==configuredChannel
          ? ' 注意：商家原有 Login Channel '+savedChannel+' 與目前全站登入 Channel '+configuredChannel+' 不同；修改登入 LIFF 須使用全站 Channel，但單獨修改管理員通知不必變更原登入資料。':'')
      : '尚未設定商家共用登入資料；請輸入目前環境的管理端 Login Channel 及相符 LIFF。';
    lock();
  }
  function renderShared() {
    const container=adapter?.sharedRoot||contentNode();
    if(!container)return;
    if(!views.size){shared?.section.remove();shared=null;container.querySelector('[data-merchant-shared-shortcut]')?.remove();return;}
    // Business operation pages link to the merchant's single settings entrance.
    // The same protected write stays tenant-scoped and cannot be duplicated.
    if(!adapter && document.getElementById('adminView')){
      const featureContent=contentNode();
      if(!featureContent)return;
      let shortcut=featureContent.querySelector('[data-merchant-shared-shortcut]');
      if(!shortcut){
        shortcut=node('p','','business-line-summary');
        shortcut.dataset.merchantSharedShortcut='true';
        const anchor=node('a','前往「我的商家」統一設定共用登入與管理員通知');
        anchor.className='business-shared-entry-link';
        shortcut.append(anchor);
        featureContent.prepend(shortcut);
      }
      shortcut.querySelector('a').href='/admin/workspace.html?business='+encodeURIComponent(tenant.slug)+'&settings=shared';
      const notice=views.get('booking')?.routes?.get('admin');
      if(notice)notice.form.hidden=true;
      return;
    }
    if(!shared){
      const section=node('section','','business-line-settings business-line-shared');
      section.id=domId('businessLineSharedSection');
      section.dataset.businessLineShared='true';
      section.append(node('h2','商家共用登入設定'),
        node('p','下方同一個儲存按鈕包含商家共用 LIFF／LINE 入口與管理員接收通知。有變更時一次驗證、一次交易寫入；任一項失敗則兩者都不更新。管理端 LINE 登入 Channel 仍由本環境統一驗證。'));
      const form=node('form');
      form.id=domId('businessLineSharedForm');form.noValidate=true;
      addField(form,'adminLiffId','商家管理端 LIFF ID 或 LINE 入口網址');
      addField(form,'adminChannelId',businessLogin.adminChannelId);
      const status=node('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      const save=node('button','一起儲存登入與管理員通知設定','button button-dark');
      save.type='submit';save.setAttribute('form',form.id);
      const reload=node('button','載入最新共用登入設定','button button-outline');reload.type='button';
      const actions=node('div','','business-shared-actions');
      actions.dataset.sharedActions='true';
      actions.setAttribute('role','group');
      actions.setAttribute('aria-label','商家共用登入與管理員通知操作');
      actions.append(save,reload);
      form.append(status);section.append(form,actions);
      shared={section,form,status,save,reload,actions,pending:null,dirty:new Set(),derived:new Set()};
      reload.onclick=()=>{if(saving || pendingOperation())return;
        shared.dirty.clear();shared.derived.clear();void load(true);};
      form.addEventListener('input',event=>{
        shared.dirty.add(event.target.name);shared.derived.delete(event.target.name);
        normalizeShared(event.target);status.textContent='共用登入設定尚未儲存。';lock();
      });
      form.addEventListener('submit',event=>void saveShared(event));
    }
    if(shared.section.parentElement!==container)container.prepend(shared.section);
    // Keep the existing booking/admin notification route, credentials and API.
    // Reparent its single form next to the common Login fields; do not duplicate
    // the sensitive Token input or expose it in the Login request.
    const adminRoute=views.get('booking')?.routes?.get('admin');
    if(adminRoute){
      if(!shared.adminNotice){
        const panel=node('div','','business-shared-admin-notifications');
        panel.dataset.sharedAdminNotifications='true';
        panel.append(node('h3','管理員接收通知'),
          node('p','管理員通知由下方輸入的 LINE 官方帳號 Messaging API Channel 發送，與商家管理端 LIFF／登入 Channel 獨立。可指定與櫃檯或其他商家相同的官方帳號作為「僅推播」通道，不接管對方 Webhook。管理員須已加入該官方帳號，且其 LINE User ID 必須可被此通道識別；跨 Provider 需要另外完成收件人綁定。已儲存 Token 不回填，同一通知 Channel 可留空保留。'));
        shared.section.append(panel);shared.adminNotice=panel;
      }
      adminRoute.form.hidden=false;
      if(adminRoute.form.parentElement!==shared.adminNotice)
        shared.adminNotice.append(adminRoute.form);
    }else if(shared.adminNotice){
      shared.adminNotice.remove();shared.adminNotice=null;
    }
    // Keep the shared form valid: its single submit belongs to the footer
    // via form=, rather than nesting it inside the admin notification form.
    if(shared.section.lastElementChild!==shared.actions)shared.section.append(shared.actions);
    updateShared();
  }
  function validForm(form) {
    const invalid=[...form.querySelectorAll('input,select')].find(input=>!input.disabled&&!input.validity.valid);
    if(invalid){for(let p=invalid.parentElement;p&&p!==form;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;invalid.focus();form.reportValidity();return false;}
    return true;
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
    if (!tenant) return;
    if(view.webhook && view.webhookVersion!==tenant.version){
      view.webhookVersion=tenant.version;view.webhook.endpoint.value='';view.webhook.copy.disabled=true;
      view.webhook.status.textContent='讀取狀態可查看已儲存的設定；檢查連線會確認 LINE Channel，真人收件需另外驗收。';
    }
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
        shared.status.textContent='登入欄位未通過格式或 Channel／LIFF 對應檢查；尚未提交，資料庫沒有變更。';
        return;
      }
      if(adminRoute?.dirty && !validForm(adminRoute.form)){
        shared.status.textContent='管理員通知 Channel 或 Token 尚未填寫正確；尚未提交，資料庫沒有變更。';
        adminRoute.status.textContent=shared.status.textContent;
        return;
      }
      if(!changed && !adminRoute?.dirty){
        const refreshed=await load(true);
        if(refreshed && epoch===generation && shared)
          shared.status.textContent='未偵測到設定異動；已重新載入伺服器目前儲存的資料，沒有新增寫入。';
        return;
      }
      const configuredChannel=window.MemberAdminSession?.get()?.config?.adminLiffId?.split('-')[0];
      if(changed && configuredChannel && line.adminChannelId!==configuredChannel){
        shared.status.textContent='登入設定未儲存：目前環境的管理端登入 Channel 為 '+configuredChannel+'，但你輸入的是 '+line.adminChannelId+'。這次未向後端送出寫入，請改用本站管理端 Channel 及同屬該 Channel 的 LIFF ID；僅修改通知時則不需要更換登入設定。';
        return;
      }
      if(changed && !window.confirm('確定修改商家共用登入資料？這只會更新商家設定，不會切換全站管理端 LINE 登入。請先確認新 LIFF 所屬 Channel 與 LINE Developers Endpoint URL。'))return;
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
      await request(action,payload);
      // Always read the real server snapshot before reporting success; the
      // previous reload path mistakenly kept locally dirty shared inputs.
      const readback=await request('platform.application.bootstrap');
      const latest=readback.tenant;
      const route=latest?.moduleLine?.booking?.notifications?.admin;
      if(!latest || latest.slug!==tenant.slug
        || latest.line?.adminChannelId!==saved.line.adminChannelId
        || latest.line?.adminLiffId!==saved.line.adminLiffId
        || (combined && (route?.mode!==saved.notification.mode
          || (saved.notification.mode==='custom' && route?.channelId!==saved.notification.messagingChannelId))))
        throw Object.assign(Error('伺服器回讀與剛才儲存的設定不一致；請重試相同操作，避免覆蓋資料。'),{uncertain:true});
      tenant=latest;shared.pending=null;shared.dirty.clear();shared.derived.clear();
      if(combined && adminRoute){
        adminRoute.dirty=false;adminRoute.token.value='';
        adminRoute.status.textContent=noticeOnly
          ? '管理員通知設定已儲存並從伺服器確認；既有管理端登入資料未變更。'
          : '管理員通知設定已與 LIFF 一起儲存，並從伺服器確認。';
      }
      adapter?.onUpdate?.(tenant);
      for(const view of views.values())update(view);
      updateShared();
      shared.status.textContent='已儲存並從伺服器核對最新設定；管理端原 LINE 登入身分維持不變，管理員通知依所選 Messaging API Channel 推播。';
    }catch(error){
      if(epoch!==generation)return;
      const explanation=error.uncertain
        ? '儲存結果尚未確認，請重試同一操作。'
        : shared?.pending?.noticeOnly
          ? '管理員通知儲存被拒絕；既有登入資料未變更。'
          : '儲存被拒絕，登入與管理員通知設定均未更新。';
      const channelAdvice=error.code==='LINE_CHANNEL_IN_USE'
        ? ' 目前資料與其他商家的 Channel 所有權衝突。管理員通知的純推播通道允許共用，但登入、會員通知或其他接收 Webhook 的設定仍須使用本商家授權的 Channel；請確認本次提交的欄位與後端版本。'
        : '';
      shared.status.textContent=explanation+' '+error.message+channelAdvice;
      if(adminRoute)adminRoute.status.textContent=shared.status.textContent;
      if(!error.uncertain)shared.pending=null;
      if(['BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code))clear();
      if(error.code==='PLATFORM_CONFLICT' && shared)
        shared.status.textContent+=' 請載入最新共用設定再重試。';
    }finally{if(epoch===generation){saving=false;lock();}}
  }
  async function saveEntry(view, event) {
    event.preventDefault();
    const epoch=generation;
    const firstTimeShared=!(tenant?.line?.adminChannelId && tenant?.line?.adminLiffId);
    if (saving || (!view.pending && pendingOperation()) || !tenant || grants[view.feature] !== true || tenant.features?.[view.feature] !== true) return;
    if (!view.pending) {
      // First-time merchant Login is now configured only in My Merchants.
      // Never send a module save with blank shared identity and show a useful route.
      if(firstTimeShared && !shared){
        view.status.textContent='請先到「我的商家 → 共用登入與通知」完成商家共用登入設定，再儲存本功能 LINE 入口。';
        return;
      }
      normalizeEntry(view);normalizeShared();
      if(firstTimeShared && shared && !validForm(shared.form))return;
      if(!validForm(view.form)){
        if(shared)shared.status.textContent='請先填寫目前功能的 LIFF ID 與會員 Login Channel，才能完成首次共用登入設定。';
        return;
      }
      const line = {...tenant.line,...tenant.moduleLine?.[view.feature]?.line};
      // Merge only this form's edited fields into the last server snapshot.
      // Other modules' unsaved drafts never enter this request.
      for (const input of view.form.querySelectorAll('input'))
        if (view.dirty.has(input.name) || view.derived.has(input.name) || !line[input.name]) line[input.name] = input.value.trim();
      // An unsaved shared form is never smuggled into a module save.
      // Only the legacy first-time setup path carries those fields.
      if(firstTimeShared)for (const input of shared?.form.querySelectorAll('input') || [])
        if(shared.dirty.has(input.name) || shared.derived.has(input.name) || !line[input.name])line[input.name]=input.value.trim();
      // Preserve stored legacy module secrets; LINE entry only edits identity and LIFF.
      view.pending = {feature:view.feature, expectedVersion:tenant.version, requestId:crypto.randomUUID(), line,
        credentials:{channelAccessToken:'',channelSecret:''}};
    }
    saving = true; lock(); view.status.textContent = '正在儲存' + view.label + ' LINE 設定…';
    try {
      const result = await request('platform.line.save', view.pending);
      tenant = result.tenant; view.pending = null; view.dirty.clear();view.derived.clear();
      if(shared && firstTimeShared){shared.dirty.clear();shared.derived.clear();}
      adapter?.onUpdate?.(tenant);
      for (const v of views.values()) update(v, v === view);
      updateShared();
      view.status.textContent = view.label + ' LINE 設定已儲存，其他功能的 Channel、LIFF 與憑證均維持原設定。';
    } catch (error) {
      if(epoch!==generation)return;
      view.status.textContent = error.message;
      if(shared)shared.status.textContent=error.message;
      if (!error.uncertain) view.pending = null;
      if (['FEATURE_DISABLED','TENANT_SUSPENDED','PLATFORM_APPLICATION_NOT_APPROVED','BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code)) {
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
      if (['FEATURE_DISABLED','TENANT_SUSPENDED','BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED'].includes(error.code)) {
        clear();
      }
    } finally { if(epoch===generation){saving = false; lock();} }
  }
  async function testNotification(view,route) {
    const epoch=generation;
    if (saving || (!route.testPending && pendingOperation()) || !tenant || grants[view.feature] !== true || route.dirty) return;
    route.testPending ||= {feature:view.feature,purpose:route.purpose,expectedVersion:tenant.version,requestId:crypto.randomUUID()};
    saving=true;lock();route.status.textContent='正在傳送測試通知給目前登入的管理員…';
    try {
      await request('platform.notifications.test',route.testPending);route.testPending=null;
      route.status.textContent='LINE 已接受測試通知，請確認目前帳號已加入該官方帳號好友。';
    } catch(error) {if(epoch!==generation)return;route.status.textContent=error.message;if(!error.uncertain)route.testPending=null;}
    finally{if(epoch===generation){saving=false;lock();}}
  }
  function notificationForms(view) {
    view.routes = new Map();
    if (!view.path) return;
    if (view.feature === 'calendar') return; // There is no calendar push event yet.
    const details = node('details'); details.open=true;details.append(node('summary','本功能通知接收用途（需要時設定）'));
    const purposeHelp = {membership:'會員加入與權益',points:'集點與兌換',events:'活動與票券',booking:'預約狀態'}[view.feature];
    details.append(node('p',purposeHelp + '通知請直接輸入 LINE 官方帳號 Messaging API Channel ID 與完整 Channel access token。官方帳號與登入 Channel 須屬於相同 LINE Provider；預約管理通知僅送給商家已授權管理員。'));
    for (const purpose of view.feature === 'booking' ? ['admin','member'] : ['member']) {
      const form = node('form'); form.noValidate=true;form.id = domId('notification-' + view.feature + '-' + purpose);
      form.append(node('h3',purpose === 'admin' ? '管理員接收通知' : '會員接收通知'));
      const disabledLabel=node('label');disabledLabel.className='business-notification-toggle';const disabled=node('input');disabled.type='checkbox';disabled.name='notificationDisabled';
      disabledLabel.append(disabled,node('span','停用此用途通知'));form.append(disabledLabel);
      const fields=node('div','','business-line-fields');fields.id=form.id+'-fields';
      const channel=addField(fields,'messagingChannelId','LINE 官方帳號 Messaging API Channel ID');
      const token=addField(fields,'channelAccessToken','LINE 官方帳號 Channel access token（long-lived）',true);
      token.nextElementSibling.textContent='Messaging API → Channel access token (long-lived)。已儲存 Token 不會回填；新增、啟用或更換帳號時請輸入完整 Token。';
      form.append(fields);
      const summary=node('p'),status=node('p'); status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      const save=node('button','驗證並儲存通知設定','button button-outline');save.type='submit';
      const test=node('button','傳送測試給我','button button-outline');test.type='button';
      const route={purpose,form,disabled,channel,token,fields,summary,status,save,test,dirty:false,pending:null,testPending:null};
      test.onclick=()=>void testNotification(view,route);
      if(purpose==='admin'){
        // One visible submit for the shared admin section; keep the separate
        // test button, never send or expose the stored notification secret.
        form.append(summary,test,status);
        form.addEventListener('submit',event=>void saveShared(event));
        route.save=null;
      }else{
        form.append(summary,save,test,status);
        form.addEventListener('submit',event=>void saveNotification(view,route,event));
      }
      form.addEventListener('input',()=>{
        channel.required=!disabled.checked;
        const saved=tenant?.moduleLine?.[view.feature]?.notifications?.[purpose];
        token.required=!disabled.checked && !(saved?.mode==='custom' && saved.channelId===channel.value.trim());
        if(disabled.checked)token.value='';
        route.dirty=noticeDraftChanged(view,route);
        status.textContent=route.dirty
          ? purpose==='admin'
            ? '管理員通知尚未儲存。請先按「一起儲存登入與管理員通知設定」，儲存成功後才能傳送測試。'
            : '本用途有尚未儲存的設定，請先儲存後傳送測試。'
          : saved?.mode==='disabled' || !saved
            ? '目前欄位與已儲存設定相同；此用途尚未設定通知，測試時仍由後端驗證權限與通知設定。'
            : '目前通知欄位與伺服器已儲存的設定一致，可直接傳送測試。';
        lock();
      });
      view.routes.set(purpose,route);details.append(form);
    }
    view.section.append(details);
  }
  function selectFeature(feature) {
    activeFeature = views.has(feature) ? feature : views.keys().next().value || null;
    for (const [name, view] of views) {
      const selected = name === activeFeature;
      view.section.hidden = !selected;
      const button = find(domId('businessLineFeatureTab-' + name));
      if (button) {button.setAttribute('aria-selected',String(selected));button.tabIndex = selected ? 0 : -1;}
    }
    adapter?.onSelect?.(activeFeature);
  }
  function renderNav() {
    const nav = navNode();
    if (!nav) return;
    const signature = [...views.keys()].join('|');
    if (signature !== navSignature) {
      navSignature = signature;
      nav.replaceChildren();
      for (const [feature, view] of views) {
        const button = node('button',view.label);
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
  function webhookPanel(view){
    const panel=node('details');panel.open=true;panel.dataset.lineWebhook=view.feature;
    panel.append(node('summary','Webhook 連線診斷'));
    panel.append(node('p','僅使用 LIFF 入口時可略過。需要接收事件時，先儲存 Messaging API 設定，再檢查連線。設定 Webhook URL 前，請確認該 Channel 的現有回呼用途。'));
    const refresh=node('button','讀取 Webhook 狀態','button button-outline'),check=node('button','檢查 LINE 連線','button button-outline'),copy=node('button','複製 Webhook URL','button button-outline');
    for(const button of [refresh,check,copy])button.type='button';copy.disabled=true;
    const label=node('label','已確認的接收網址'),endpoint=node('input');endpoint.type='url';endpoint.readOnly=true;
    endpoint.id=domId('lineWebhookEndpoint-'+view.feature);label.htmlFor=endpoint.id;label.append(endpoint);
    const status=node('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const run=async(action)=>{
      const epoch=generation;
      if(saving || pendingOperation() || !tenant || grants[view.feature]!==true || (action==='platform.webhook.check' && view.dirty.size>0))return;
      saving=true;lock();status.textContent='正在檢查…';
      try{
        const result=await request(action,{feature:view.feature});endpoint.value=result.endpoint;
        status.textContent=(result.configurationState==='optional'?'LIFF 入口可獨立使用；Messaging API 尚未設定。':'Messaging API 設定已儲存。')
          +' LINE API：'+(result.apiState==='accepted'?'已接受連線檢查':'尚未確認')
          +'；Webhook 簽章：'+(result.ingressState==='verified'?'已驗證':'尚未收到有效請求')
          +'；真人收件：待驗收。'
          +(result.lastEventAt?' 最後事件：'+new Date(result.lastEventAt).toLocaleString('zh-TW')+'。':'');
      }catch(error){
        if(epoch!==generation)return;
        endpoint.value='';status.textContent=error.message;
        if(['FEATURE_DISABLED','TENANT_SUSPENDED','BUSINESS_FORBIDDEN','AUTH_INVALID','TENANT_EXPIRED','TENANT_REAUTH_REQUIRED','PLATFORM_QUALIFICATION_REQUIRED','PLATFORM_QUALIFICATION_SUSPENDED','PLATFORM_APPLICATION_NOT_FOUND'].includes(error.code)){
          clear();
        }
      }finally{if(epoch===generation){saving=false;lock();}}
    };
    refresh.onclick=()=>void run('platform.webhook.status');check.onclick=()=>void run('platform.webhook.check');
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(endpoint.value);status.textContent='Webhook URL 已複製；請先確認 Channel 現有回呼用途，再由授權人員設定。';}catch{endpoint.focus();endpoint.select();status.textContent='請複製上方已選取的 Webhook URL。';}};
    panel.append(refresh,check,label,copy,status);view.webhook={refresh,check,copy,endpoint,status};view.section.append(panel);
  }
  function render() {
    const created=new Set(),container = contentNode();
    if (!container) return created;
    for (const [feature, [panelName, label, path, key]] of Object.entries(modules)) {
      const allowed = grants[feature] === true && tenant?.features?.[feature] === true;
      if (!allowed || !path) { if(views.has(feature))discard(views.get(feature)); views.delete(feature); continue; }
      if (views.has(feature)) continue;
      const section = node('section', '', 'business-line-settings'); section.dataset.businessLineFeature = feature;
      section.id=domId('businessLineSection-'+feature);section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',domId('businessLineFeatureTab-'+feature));
      section.append(node('h2', label + '｜LINE 設定'));
      section.append(node('p', featureGuides[feature]));
      const status = node('p'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
      const view = {feature, label, path, key, section, status, dirty:new Set(),derived:new Set(), links:node('div','','business-client-links')};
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
      section.append(status); notificationForms(view);webhookPanel(view);
      section.append(view.links, reload); container.append(section); views.set(feature,view);created.add(view);update(view);
    }
    renderShared();renderNav();
    return created;
  }
  async function load(force = false, source = null) {
    if (loading || saving || pendingOperation()) return false;
    const epoch=generation,business=adapter?.business||window.MemberAdminSession?.get()?.config.business;if(!business)return;
    loading = true;
    try {
      const result = await request('platform.application.bootstrap');
      if (!result.tenant || result.tenant.slug !== business || result.application?.status !== 'approved' || (result.tenant.status === 'suspended' || result.tenant.expired)) throw Object.assign(Error('此商家的 LINE 設定權限尚未開放。'),{code:'BUSINESS_FORBIDDEN'});
      // A newer server tenant version can unlock a newly approved module.
      // At the same/older version, keep local revocations fail-closed, since a
      // bootstrap may have raced a more recent workspace permission update.
      const serverVersion = Number(result.tenant.version);
      const localVersion = Number(tenant?.version);
      const serverIsNewer = Boolean(tenant) && Number.isFinite(serverVersion)
        && Number.isFinite(localVersion) && serverVersion > localVersion;
      const nextGrants = Object.fromEntries(Object.entries(result.tenant.features)
        .map(([key, enabled]) => [key, enabled === true && (serverIsNewer || grants[key] === true)]));
      const grantsChanged = JSON.stringify(grants) !== JSON.stringify(nextGrants);
      tenant = result.tenant;
      grants = nextGrants;
      if (grantsChanged) {
        // Reconcile merchant tabs with the same authoritative tenant snapshot.
        window.BusinessWorkspace?.apply({ business: tenant, features: grants });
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
    if(tenant&&(data.business?.slug&&data.business.slug!==tenant.slug || Object.keys(grants).some(key=>grants[key]===true&&data.features?.[key]!==true)))clear();
    const changed = JSON.stringify(grants) !== JSON.stringify(data.features);
    grants = {...data.features}; render();
    if (!tenant || changed) return load();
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
  window.BusinessLineSettings = Object.freeze({apply,select:selectFeature,mount,clear});
})();
