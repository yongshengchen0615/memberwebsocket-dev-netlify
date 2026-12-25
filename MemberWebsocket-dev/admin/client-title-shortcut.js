(() => {
  'use strict';
  // The UI is convenience only: LINE verification, current qualification,
  // business ownership, suspension and versioning are enforced by platform-api/SQL.
  const validBusiness = value => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
  const el = id => document.getElementById(id);
  const form = el('clientPageTitleForm');
  const input = el('clientPageTitleInput');
  const save = el('clientPageTitleSave');
  const versionBox = el('clientBuildVersionVisibility');
  const versionSwitches = [...(versionBox?.querySelectorAll?.('[data-version-feature]') || [])];
  const tab = el('clientPageTitleTab');
  const panel = el('clientPageTitleShortcut');
  let generation = 0, config = null, token = '', tenant = null, pending = null, saving = false;
  let fallback = '', validating = false, accessCurrent = false;

  function drawVersionChoices(merchant) {
    const granted = new Set(merchant?.clientVersionFeatures ||
      Object.entries(merchant?.features || {}).filter(([,on])=>on===true).map(([key])=>key));
    let count=0;
    for(const option of versionSwitches){
      const key=option.dataset.versionFeature;
      const native=window.NativeAdminWorkbench;
      const rootMerchant=Boolean(native?.getSession?.()?.config?.business&&native.getSession().config.business===merchant?.slug);
      const activeInThisView=!native||rootMerchant||native.isPreparingFeatures?.()===true||merchant?.features?.[key]===true;
      const visible=Boolean(merchant?.clientVersionVisibility)&&granted.has(key)&&activeInThisView;
      option.parentElement.hidden=!visible;
      option.disabled=!visible;
      option.checked=merchant?.clientVersionVisibility?.[key]!==false;
      let inactive=option.parentElement.querySelector?.('[data-root-display-feature-inactive]');
      if(visible&&rootMerchant&&merchant?.features?.[key]!==true){
        if(!inactive){inactive=document.createElement('span');inactive.dataset.rootDisplayFeatureInactive='true';option.parentElement.append(inactive);}
        inactive.textContent='（未啟用）';
      }else inactive?.remove();
      if(visible) count++;
    }
    if(versionBox)versionBox.hidden=count===0;
  }
  const visibilityChanges=()=>Object.fromEntries(versionSwitches.filter(option=>!option.parentElement.hidden &&
    option.checked!==(tenant?.clientVersionVisibility?.[option.dataset.versionFeature]!==false))
    .map(option=>[option.dataset.versionFeature,option.checked]));
  const syncVersionLock=locked=>versionSwitches.forEach(option=>{
    option.disabled=locked||option.parentElement.hidden;
  });

  function status(message) { if (el('clientPageTitleStatus')) el('clientPageTitleStatus').textContent = message; }
  function preview() {
    const title = input?.value.trim() || fallback;
    if (el('clientPageTitlePreview')) el('clientPageTitlePreview').textContent = tenant && title ? title + '｜預約' : '載入中…';
  }
  function clear() {
    generation += 1;
    config = null; token = ''; tenant = null; pending = null; saving = false;
    fallback = ''; validating = false; accessCurrent = false;
    if (form) form.reset();
    drawVersionChoices(null);
    if (input) { input.disabled = true; input.placeholder = '請先選擇已授權的商家'; }
    if (save) { save.disabled = true; save.textContent = '儲存網頁抬頭'; }
    const wasSelected = tab?.getAttribute('aria-selected') === 'true';
    if (tab) { tab.hidden = true; tab.disabled = true; tab.dataset.businessAllowed = 'false'; tab.setAttribute('aria-selected', 'false'); }
    if (panel) { panel.hidden = true; panel.classList.add('hidden'); }
    if (wasSelected) el('membersTab')?.click?.();
    status('');
    preview();
  }
  async function request(action, payload, scope) {
    const native=window.NativeAdminWorkbench;
    if(native){
      if(native.getSession()?.config?.business!==scope)throw Object.assign(new Error('商家工作台登入已失效。'),{status:401});
      return native.request(action==='platform.settings.access'?'platform.client-display.get':action,payload);
    }
    const url = new URL(config.supabaseFunctionUrl);
    url.pathname = url.pathname.replace(/\/api\/?$/, '/platform-api');
    if (!url.pathname.endsWith('/platform-api') || url.protocol !== 'https:')
      throw new Error('管理端服務入口設定不正確，請聯絡總管理員。');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url.href, {
        method: 'POST', cache: 'no-store',
        headers: {'Content-Type':'application/json', apikey:config.supabasePublishableKey},
        body: JSON.stringify({action, idToken:token, business:scope, ...payload}),
        signal: controller.signal,
      });
      let body;
      try { body = await response.json(); }
      catch { throw Object.assign(new Error('無法確認伺服器回應。'), {uncertain: true,status:response.status}); }
      if (!response.ok || body?.ok !== true) {
        throw Object.assign(new Error(body?.error?.message || '無法完成設定。'), {
          status: response.status, code: body?.error?.code,
        });
      }
      return body.data;
    } finally { clearTimeout(timer); }
  }
  async function load(scope, epoch, initial=true) {
    if(validating)return;
    validating=true;
    try {
      const result = await request('platform.settings.access', {}, scope);
      if (generation !== epoch) return;
      const found = result?.tenant;
      if (result?.permissions?.clientPageTitle === false || (found && (found.slug!==scope || found.status!=='active' || found.expired===true)))
        throw Object.assign(new Error('目前沒有此商家的網頁抬頭修改權限。'),{denied:true});
      if(result?.permissions?.clientPageTitle!==true||!found||!Number.isSafeInteger(found.version)||found.version<1)
        throw new Error('無法確認此商家的網頁抬頭設定。');
      accessCurrent=true;
      // A write can start while a non-blocking recheck is in flight.
      if(!initial&&(saving||pending))return;
      if(!initial&&tenant&&(input.value.trim()!==(tenant.siteTitle||'')||Object.keys(visibilityChanges()).length)){
        input.disabled=false;save.disabled=false;
        // Keep unsaved edits with their original version, never turn stale
        // drafts into writes against a more recent server snapshot.
        return;
      }
      tenant = found;
      fallback = found.name || '會員系統';
      input.value = found.siteTitle || '';
      drawVersionChoices(found);
      input.placeholder = fallback;
      input.disabled = false;
      save.disabled = false;
      if (tab) { tab.hidden = false; tab.disabled = false; tab.dataset.businessAllowed = 'true'; }
      preview();
      status('已讀取商家目前設定。');
    } catch (error) {
      if (generation !== epoch) return;
      if(error.denied||[401,403,404].includes(error.status)){
        clear();
        status(error.message || '目前沒有此商家的網頁抬頭修改權限。');
      }else{
        // A temporary transport or upstream failure is not revocation.
        // Preserve the saved snapshot and unsaved text; retry on focus/reconnect.
        accessCurrent=false;
        save.disabled=true;
        status(tenant?'暫時無法確認網頁抬頭權限，草稿已保留，恢復連線後請再試。'
          :'暫時無法讀取網頁抬頭設定，恢復連線後請再試。');
      }
    } finally {
      if(generation===epoch)validating=false;
    }
  }
  function sync(nextConfig, idToken) {
    clear();
    const scope = typeof nextConfig?.business === 'string' ? nextConfig.business : '';
    const nativeScope=window.NativeAdminWorkbench?.getSession?.()?.config?.business;
    if ((nextConfig?.productizedAdmin !== true && nativeScope!==scope) || !validBusiness(scope) ||
        typeof idToken !== 'string' || !idToken) return;
    config = nextConfig; token = idToken;
    const epoch = generation;
    status('正在讀取商家網頁抬頭…');
    void load(scope, epoch);
  }
  const retrySettings=()=>{
    if(!document.hidden&&config?.business&&!saving&&!pending)void load(config.business,generation,false);
  };
  window.addEventListener('focus',retrySettings);
  window.addEventListener('online',retrySettings);
  input?.addEventListener('input', () => {
    if (saving || pending || !tenant) return;
    preview();
    status('尚未儲存。');
  });
  versionBox?.addEventListener('change', () => {
    if(saving||pending||!tenant) return;
    save.textContent=Object.keys(visibilityChanges()).length?'儲存用戶端設定':'儲存網頁抬頭';
    status('尚未儲存。');
  });
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !tenant || !config || !token || (!accessCurrent&&!pending)) return;
    if (!pending) {
      if (!form.reportValidity()) return;
      const title = input.value.trim();
      if (Array.from(title).length > 60 || /[\u0000-\u001f\u007f]/.test(title)) {
        status('顯示名稱最多 60 字，且不能包含控制字元。'); return;
      }
      const versionVisibility=visibilityChanges();
      pending = { title, expectedVersion:tenant.version, requestId:crypto.randomUUID(),
        ...(Object.keys(versionVisibility).length?{versionVisibility}:{}) };
    }
    const epoch = generation, scope = config.business;
    saving = true; input.disabled = true; save.disabled = true; syncVersionLock(true);
    status(pending.versionVisibility?'正在儲存用戶端設定…':'正在儲存網頁抬頭…');
    try {
      const result = await request('platform.title.save', pending, scope);
      if (generation !== epoch) return;
      if (result?.tenant?.slug !== scope || !Number.isSafeInteger(result.tenant.version))
        throw Object.assign(new Error('無法確認儲存結果；請重新整理管理端。'), {uncertain:true});
      tenant = result.tenant; fallback = tenant.name || fallback;
      const changedDisplay=Boolean(pending.versionVisibility);
      pending = null;
      input.value = tenant.siteTitle || '';
      drawVersionChoices(tenant);
      input.placeholder = fallback;
      preview();
      status(changedDisplay?'已儲存。重新開啟用戶端即可看到版本號設定。':'已儲存。重新開啟用戶端即可看到新的分頁標題。');
    } catch (error) {
      if (generation !== epoch) return;
      if (error?.status === 401 || error?.status === 403) {
        clear(); return;
      }
      const uncertain = error?.uncertain || !Number.isInteger(error?.status) || error.status >= 500;
      if (!uncertain) pending = null;
      if (error?.status === 409) {
        // Never auto-retry a stale version. The manager must refresh first.
        tenant = null;
        status('商家設定已由其他管理員變更，請重新整理管理端後再修改。');
      } else {
        status(uncertain ? '儲存結果尚未確認，請按「重試相同操作」，避免重複提交。' :
          (error.message || '儲存失敗。請檢查輸入後重試。'));
        if (uncertain) save.textContent = '重試相同操作';
      }
    } finally {
      if (generation === epoch) {
        saving = false; input.disabled = !tenant; syncVersionLock(!tenant||Boolean(pending));
        save.disabled = !tenant || (!accessCurrent&&!pending); if (!pending) save.textContent = '儲存網頁抬頭';
      }
    }
  });
  Object.defineProperty(window, 'ClientPageTitleShortcut', {
    value: Object.freeze({sync, clear}), writable: false, configurable: false,
  });
})();
