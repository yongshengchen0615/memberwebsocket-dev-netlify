(() => {
  'use strict';
  if (window.MerchantNotificationEntry?.mountIfRequested()) return;
  const workspaceDocument=document;
  const workspaceAlive=()=>workspaceDocument.defaultView?.document===workspaceDocument;
  const el = id => workspaceAlive()?workspaceDocument.getElementById(id):null;
  const merchantEntry = document.documentElement.dataset.workspace === 'merchant';
  const currentQuery=new URLSearchParams(location.search);
  const rootMerchantSurface=!merchantEntry?currentQuery.get('merchantView'):null;
  const rootMerchantSlug=rootMerchantSurface!==null?currentQuery.get('merchant'):null;
  let rootBrowseGeneration=0,rootBrowseReady=false,rootCanEnterMerchant=false;
  const rootMerchantHref=(surface,merchant)=>'/platform/?'+new URLSearchParams({merchantView:surface,merchant});
  const merchantBridgeHref=(surface,business)=>(surface==='frontdesk'?'/admin/frontdesk-settings/':'/admin/')
    +'?'+new URLSearchParams({business,platformView:'1'});
  const selectedBusiness=window.BusinessContext?.slug || new URLSearchParams(location.search).get('business') || '';
  // Historic deep links now open a dedicated page; no admin workspace mounts.
  if(merchantEntry&&selectedBusiness&&new URLSearchParams(location.search).get('settings')==='frontdesk'){
    location.replace('/admin/frontdesk-settings/?business='+encodeURIComponent(selectedBusiness));
    return;
  }
  // Preserve the legacy API contract while retiring these management features.
  const featureKeys=['membership','points','events','calendar','integrations','booking','testing','usage','frontdesk','technician'];
  // Presentation order is independent of the canonical feature keys sent to the API.
  const visibleFeatureKeys=['membership','points','events','calendar','booking','technician','frontdesk'];
  const visibleFeatureEntries=features=>visibleFeatureKeys.filter(key=>Object.hasOwn(features,key)).map(key=>[key,features[key]]);
  // Labels mirror the merchant admin tabs; authorization keys stay unchanged.
  const rootPermissionLabels=Object.freeze({
    membership:'會員卡',points:'集點卡',events:'活動票券',calendar:'會員活動',
    booking:'預約',technician:'技師',memberLineSettings:'LINE 設定',clientPageTitle:'網頁抬頭',
  });
  const permissionLabel=(key,fallback=key)=>Object.hasOwn(rootPermissionLabels,key)?rootPermissionLabels[key]:fallback;
  const isV2=()=>state.config?.merchantApprovalVersion===2;
  const isAccount=()=>merchantEntry&&isV2()&&!selectedBusiness;
  let refreshTimer=null,refreshBusy=false,rootRefreshBusy=false,rootManualQueued=false,rootSnapshot='',rootRevision=0;
  const form = el('tenantForm'), dialog = el('tenantDialog');
  const fields = form.elements;
  const lineKeys = ['adminChannelId','memberChannelId','messagingChannelId','adminLiffId','memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId'];
  const state = {config:null,idToken:'',features:{},tenants:[],applications:[],current:null,pending:null,busy:false,approval:null,merchant:null,merchantPending:null,qualification:null,qualifications:[],ownerApplications:[],adminLineAssignments:[],adminLineEndpoints:[],adminNoticeLogins:[],adminLineAssignment:null};
  const LOGIN_RETURN_KEY=merchantEntry?'admin-line-login-return-v1':'platform-line-login-return-v1';
  const LOGIN_RETURN_TTL_MS=180_000;
  const AUTO_LOGIN_ATTEMPT_KEY=merchantEntry?'admin-line-auto-attempt-v1':'platform-line-auto-attempt-v1';
  let rejectedLoginReturn=false;
  function markAutomaticLoginAttempt() {
    // Per-role one-attempt guard prevents redirect or reload loops when LIFF is unavailable.
    // This browser hint never grants access; every ID token is verified server-side.
    try {
      const now=Date.now();
      const previous=Number(window.sessionStorage.getItem(AUTO_LOGIN_ATTEMPT_KEY));
      if(Number.isFinite(previous)&&previous>0&&now>=previous&&now-previous<=LOGIN_RETURN_TTL_MS)return false;
      window.sessionStorage.setItem(AUTO_LOGIN_ATTEMPT_KEY,String(now));
      return true;
    } catch { return false; }
  }
  function consumeLoginReturn() {
    // A one-use navigation hint only. Authorization still happens in LINE Verify + SQL.
    let issuedAt=0;
    try {
      const raw=window.sessionStorage.getItem(LOGIN_RETURN_KEY);
      issuedAt=Number(raw);
      window.sessionStorage.removeItem(LOGIN_RETURN_KEY);
      rejectedLoginReturn=raw!==null && (!Number.isFinite(issuedAt)||issuedAt<=0||Date.now()<issuedAt||Date.now()-issuedAt>LOGIN_RETURN_TTL_MS);
    } catch { return false; }
    return !rejectedLoginReturn && Number.isFinite(issuedAt) && issuedAt>0
      && Date.now()>=issuedAt && Date.now()-issuedAt<=LOGIN_RETURN_TTL_MS;
  }
  let sharedFrontdeskCapability;
  function syncSharedFrontdeskCapability(capability, displayName) {
    if (merchantEntry || !isV2()) return;
    const access = typeof capability === 'boolean' ? capability : null;
    const notice = el('rootSharedFrontdeskAccess');
    if (access !== sharedFrontdeskCapability) {
      sharedFrontdeskCapability = access;
      if (access === true) window.RootSharedFrontdeskSettings?.mount(el('rootSharedFrontdeskSettings'),request);
      else window.RootSharedFrontdeskSettings?.clear();
    }
    if (notice) {
      notice.hidden = access === true;
      const text = access === false
        ? '目前登入的 LINE 帳號可使用平台管理功能，但只有原始總管理員能設定共用櫃檯。請使用原始總管理員的 LINE 帳號。'
        : access === null ? '暫時無法確認共用櫃檯權限。其他平台功能不受影響，請稍候或按「立即同步待審申請」。' : '';
      if (notice.textContent !== text) notice.textContent = text;
    }
    if (displayName) {
      const status = el('platformStatus');
      const role = access === true ? '總管理員' : '平台管理員';
      const text = role+' '+displayName+'，已登入。';
      if (status && status.textContent !== text) status.textContent = text;
    }
  }
  function showLoginGate(message=merchantEntry?'請重新使用 LINE 確認管理員身分。':'每次進入總管理員控制台，請重新使用 LINE 確認身分。') {
    state.idToken='';
    rootBrowseReady=false;clearRootMerchantEntry();
    window.RootSharedFrontdeskSettings?.clear();
    sharedFrontdeskCapability=undefined;
    if(el('rootSharedFrontdeskAccess'))el('rootSharedFrontdeskAccess').hidden=true;
    clearRootDesk();
    rootRevision++;
    rootSnapshot='';
    rootManualQueued=false;
    if(el('rootSyncNow'))el('rootSyncNow').disabled=false;
    if(refreshTimer){clearInterval(refreshTimer);refreshTimer=null;}
    state.pending=null;
    state.approval=null;
    state.merchantPending=null;
    if(isV2()){clearAccount();clearPrivateMerchant();state.qualification=null;state.qualifications=[];state.tenants=[];state.applications=[];el('tenantList')?.replaceChildren();el('applicationList')?.replaceChildren();el('qualificationList')?.replaceChildren();}
    for(const key of ['channelAccessToken','channelSecret']) {
      const field=el('merchantLineForm')?.elements.namedItem(key);if(field)field.value='';
    }
    if(el('onboardingJourney'))el('onboardingJourney').hidden=true;
    for(const id of ['tenantDialog','approvalDialog','grantDialog','expiryDialog','v2ReviewDialog','merchantOperatorReview','merchantApplicationDialog']) {
      const dialog=el(id);
      if(dialog?.open)dialog.close();
    }
    const authorizationNotice=el('platformAuthorizationNotice');
    if(authorizationNotice)authorizationNotice.hidden=true;
    el('platformWorkspace').hidden=true;
    el('merchantWorkspace').hidden=true;
    el('applicationWorkspace').hidden=true;
    el('platformStatus').hidden=false;
    el('platformStatus').textContent=message;
    const header=el('platformHeader');
    if(header)header.hidden=false;
  }
  function showAuthorizationDenied() {
    if(merchantEntry)return;
    // Only called for PLATFORM_ADMIN_REQUIRED after successful server-side LINE verification.
    // No client-side approval, privileged mutation, or account enumeration.
    showLoginGate('');
    el('platformAuthorizationNotice').hidden=false;
    el('platformStatus').hidden=true;
    const header=el('platformHeader');
    if(header)header.hidden=true;
    // A verified denial completes this attempt; a later page visit may retry LINE.
    try { window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY); } catch {}
  }
  function clearRootMerchantEntry(){
    rootBrowseGeneration++;
    if(el('rootMerchantEntry'))el('rootMerchantEntry').hidden=true;
    el('rootMerchantEntrySummary')?.replaceChildren();
  }
  async function openRootMerchantEntry(){
    if(!rootBrowseReady||document.hidden||!state.idToken)return;
    clearRootMerchantEntry();
    const version=rootBrowseGeneration;
    const surface=rootMerchantSurface;
    if(!['admin','frontdesk'].includes(surface)||typeof rootMerchantSlug!=='string'||rootMerchantSlug.length<3||
      rootMerchantSlug.length>40||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(rootMerchantSlug)) {
      el('platformStatus').textContent='無法辨識商家檢視入口。請從總管理端重開。';
      return;
    }
    el('platformStatus').textContent='正在確認總管理員權限…';
    try{
      const data=await request('platform.root.merchant-entry.get',{business:rootMerchantSlug,surface});
      if(version!==rootBrowseGeneration||!rootBrowseReady||document.hidden)return;
      if(data?.readOnly!==true||data.business!==rootMerchantSlug||data.surface!==surface||typeof data.name!=='string')
        throw new Error('無法確認所選商家。請從總管理端重開。');
      const title=surface==='frontdesk'?'櫃檯設定':'管理商家';
      el('rootMerchantEntryTitle').textContent=title+'｜'+data.name;
      const rows=[['商家代碼',data.business],['開放功能',visibleFeatureEntries(data.features||{})
        .filter(([,enabled])=>enabled===true).map(([key])=>permissionLabel(key,key==='frontdesk'?'櫃檯設定':key)).join('、')||'無']];
      if(surface==='frontdesk')rows.push(['櫃檯入口',data.frontdeskEnabled===true?'已啟用':'未啟用']);
      const summary=el('rootMerchantEntrySummary');
      for(const [label,value] of rows){
        const term=document.createElement('dt'),description=document.createElement('dd');
        term.textContent=label;description.textContent=value;summary.append(term,description);
      }
      const other=el('rootMerchantOtherSurface');
      other.hidden=surface==='admin'&&!(data.features?.booking===true&&data.features?.frontdesk===true);
      other.href=rootMerchantHref(surface==='frontdesk'?'admin':'frontdesk',data.business);
      other.textContent=surface==='frontdesk'?'檢視商家':'檢視櫃檯設定';
      el('rootMerchantEntry').hidden=false;
      el('platformStatus').textContent='已確認總管理員身分。';
    }catch(error){
      if(version!==rootBrowseGeneration)return;
      el('platformStatus').textContent=error?.message||'無法載入商家檢視。請從總管理端重開。';
    }
  }
  if(rootMerchantSurface!==null){
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)clearRootMerchantEntry();
      else void openRootMerchantEntry();
    });
    window.addEventListener('pagehide',clearRootMerchantEntry);
  }
  function clearLoginGate() {
    const header=el('platformHeader');
    if(header)header.hidden=false;
    el('platformStatus').hidden=false;
    const authorizationNotice=el('platformAuthorizationNotice');
    if(authorizationNotice)authorizationNotice.hidden=true;
  }
  function freshLineLogin() {
    el('platformStatus').textContent='正在重新啟動 LINE 登入…';
    try {
      window.sessionStorage.setItem(LOGIN_RETURN_KEY,String(Date.now()));
      const inClient=window.liff.isInClient();
      state.idToken='';
      // Discard the old ID token. LINE LIFF browser cannot call liff.login():
      // liff.init() automatically signs in again after a page reload.
      window.liff.logout();
      if(inClient) window.location.reload();
      else window.liff.login();
    } catch {
      try { window.sessionStorage.removeItem(LOGIN_RETURN_KEY); } catch {}
      el('platformStatus').textContent='無法啟動 LINE 登入，請重新開啟此頁。';
    }
  }
  window.addEventListener('pageshow',event=>{
    if(event.persisted && !merchantEntry) {
      // Restoring a cached Platform page must re-verify LINE, not strand the user
      // on a gate without a login button or expose a stale privileged workspace.
      showLoginGate('正在確認 LINE 身分…');
      void start();
    }
  });
  function message(text) { el('tenantFormStatus').textContent=text; }
  function uncertainError() { return Object.assign(new Error('儲存結果尚未確認。請重試同一操作，避免重複建立。'),{uncertain:true}); }
  // Only user-initiated mutations use blocking Loading; rootSync, account
  // status and merchant discovery polling must remain non-blocking.
  async function request(action, payload = {}) {
    // Keep the transport independently testable; do not rely on a module
    // global or a DOM while gateway/auth failure tests execute in isolation.
    const foregroundWrites = new Set([
      'platform.qualification.review','platform.qualification.submit',
      'platform.merchant.review','platform.merchant.submit',
      'platform.root.merchant.remove','platform.root.merchant-operator.purge','platform.root.merchant-settings.save',
      'platform.tenant.resume','platform.tenant.suspend',
      'platform.tenant.expiry.save','platform.tenant.save',
      'platform.tenant.features.save','platform.application.approve',
      'platform.application.submit','platform.line.save',
      'platform.title.save','platform.root.admin-login.save','platform.notifications.save',
      'platform.notifications.test',
    ]);
    const finishFeedback = foregroundWrites.has(action) && typeof window !== 'undefined'
      ? window.AsyncActionFeedback?.begin('正在儲存管理設定並等待後端確認…') : null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),20000);
    try {
      const url = new URL(state.config.supabaseFunctionUrl);
      url.pathname = url.pathname.replace(/\/api\/?$/, '/platform-api');
      if (!url.pathname.endsWith('/platform-api')) throw new Error('總管理員 API 設定不正確。');
      let response;
      try { response=await fetch(url.href,{method:'POST',headers:{'Content-Type':'application/json',apikey:state.config.supabasePublishableKey},body:JSON.stringify({action,idToken:state.idToken,...payload}),signal:controller.signal}); }
      catch { throw uncertainError(); }
      let body;
      try { body=await response.json(); } catch { throw uncertainError(); }
      if (!response.ok || !body.ok) {
        // An Edge gateway failure during a review may occur after the server
        // committed the mutation. Keep the same requestId for an explicit retry;
        // never silently issue a second review with a new requestId.
        if (response.status>=500 && (
          ['platform.qualification.review','platform.merchant.review'].includes(action)
          || ['PLATFORM_DATABASE_UNAVAILABLE','PLATFORM_UNAVAILABLE'].includes(body.error?.code)
        )) throw uncertainError();
        if(response.status===403 && body.error?.code==='PLATFORM_ADMIN_REQUIRED'&&!merchantEntry)showAuthorizationDenied();
        if(response.status===403 && body.error?.code==='PLATFORM_ROOT_REQUIRED'
           && !merchantEntry && action.startsWith('platform.root.frontdesk-shared.')) {
          rootRevision++;
          syncSharedFrontdeskCapability(false);
        }
        if(isV2()&&merchantEntry&&[403,404].includes(response.status)&&body.error?.code!=='MERCHANT_SETTING_FORBIDDEN'){
          clearPrivateMerchant();clearAccount();
          if(isAccount()){el('qualificationWorkspace').hidden=false;el('qualificationStatus').textContent=body.error?.message||'目前無法確認管理員資格，請重新檢查。';}
        }
        if(response.status===401 && ['AUTH_INVALID','AUTH_REQUIRED','TENANT_REAUTH_REQUIRED'].includes(body.error?.code))
          showLoginGate(merchantEntry?(body.error?.message || '一般管理員 LINE 驗證已失效，請重新登入。'):'總管理員 LINE 驗證已失效，請確認專用 LINE Login Channel。');
        throw Object.assign(new Error(body.error?.message || '操作未完成。'),{code:body.error?.code,status:response.status});
      }
      // A completed root write makes any older in-flight background snapshot obsolete.
      if(!merchantEntry&&!['platform.bootstrap','platform.qualification.list'].includes(action))rootRevision++;
      return body.data;
    } finally { clearTimeout(timer); finishFeedback?.(); }
  }
  function featureRequirements() {
    const map={membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'};
    for (const [key,name] of Object.entries(map)) fields.namedItem(name).required=Boolean(form.querySelector(`[data-feature="${key}"]`)?.checked);
  }
  // AC-635-011..017: Root-only review list. No list is available before LINE
  // authentication, and notification-recipient verification never grants access.
  let refreshMerchantOperatorReview=()=>Promise.resolve();
  let openMerchantOperatorReview=()=>{};
  let updateMerchantOperatorTenantButtons=()=>{};
  function installMerchantOperatorReview(){
    if(merchantEntry)return;
    const featureLabels={membership:rootPermissionLabels.membership,points:rootPermissionLabels.points,events:rootPermissionLabels.events,
      calendar:rootPermissionLabels.calendar,booking:rootPermissionLabels.booking,frontdesk:'櫃檯',integrations:'整合服務',testing:'測試',usage:'使用紀錄'};
    const actionLabels={
      'membership.manage':'管理會員資料、階級與條款',
      'membership.grant':'補登會員服務時數',
      'points.manage':'管理集點卡及兌換券',
      'points.grant':'發放點數',
      'events.manage':'管理活動票券及發放規則',
      'events.grant':'手動發放票券',
      'calendar.manage':'新增、修改與移除會員活動',
      'booking.review':'確認、拒絕預約與標記未到',
      'booking.edit':'新增、修改與取消預約',
      'booking.complete':'確認服務完成與處理收據',
      'booking.settings':'管理預約規則、服務項目與通知文案',
      'booking.roster':'管理技師、班表與排休',
      'frontdesk.manage':'管理櫃檯人員及設定',
      'testing.manage':'執行測試及管理測試資料'
    };
    const statuses={pending:'待審核',active:'已核准',suspended:'已停權',removed:'已移除'};
    // The per-merchant modal is never mounted on the ordinary admin workspace.
    // Only the root-authenticated tenant card can open a specific merchant.
    const panel=document.createElement('dialog');panel.id='merchantOperatorReview';
    panel.className='merchant-operator-dialog';panel.setAttribute('aria-labelledby','merchantOperatorReviewTitle');
    panel.setAttribute('aria-describedby','merchantOperatorReviewHelp');
    const header=document.createElement('header');header.className='merchant-operator-dialog-header';
    const heading=document.createElement('div');
    const eyebrow=document.createElement('p');eyebrow.className='eyebrow';eyebrow.textContent='MERCHANT / ADMINISTRATORS';
    const title=document.createElement('h2');title.id='merchantOperatorReviewTitle';title.textContent='一般管理員審核與權限';
    const merchantName=document.createElement('p');merchantName.id='merchantOperatorMerchantName';
    heading.append(eyebrow,title,merchantName);
    const close=document.createElement('button');close.type='button';close.className='secondary merchant-operator-close';
    close.textContent='關閉';close.setAttribute('aria-label','關閉一般管理員審核視窗');
    header.append(heading,close);
    const body=document.createElement('div');body.className='merchant-operator-dialog-body';
    const tip=document.createElement('p');tip.id='merchantOperatorReviewHelp';tip.className='hint';
    tip.textContent='只顯示此商家的管理員。點選人員可展開個別權限，勾選後核准；停權與移除只影響該人員，不影響同商家其他管理員。';
    const controls=document.createElement('div');controls.className='merchant-operator-toolbar';
    const filterLabel=document.createElement('label');filterLabel.textContent='審核狀態';
    const filter=document.createElement('select');filter.id='merchantOperatorStatusFilter';
    filter.setAttribute('aria-label','篩選此商家的一般管理員審核狀態');
    for(const [value,label] of [['current','目前管理員'],['pending','待審核'],['active','已核准'],['suspended','已停權'],['removed','已移除（歷史）'],['all','全部紀錄']]){
      const option=document.createElement('option');option.value=value;option.textContent=label;filter.append(option);
    }
    filter.value='current';filterLabel.append(filter);
    const reload=document.createElement('button');reload.type='button';reload.className='secondary';
    reload.textContent='更新名單';
    controls.append(filterLabel,reload);
    const counts=document.createElement('p');counts.id='merchantOperatorReviewCounts';counts.className='merchant-operator-counts';
    const feedback=document.createElement('p');feedback.id='merchantOperatorFeedback';
    feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
    const list=document.createElement('div');list.id='merchantOperatorReviewList';
    list.className='merchant-operator-person-list';
    const settingsFeedback=document.createElement('p');settingsFeedback.className='hint';
    settingsFeedback.setAttribute('role','status');
    body.append(tip,controls,counts,feedback,settingsFeedback,list);
    panel.append(header,body);
    el('platformWorkspace')?.append(panel);
    let busy=false,operators=[],selectedTenantId='',selectedOwnerId='';
    const pendingPurges=new Map();
    let settingsEpoch=0;
    const settingsForms=new Map(),settingsMounts=new Map();
    const permissionHeading='此管理員獨立功能權限';
    function createPermissionGroup(){
      const group=document.createElement('div');group.setAttribute('role','group');
      group.setAttribute('aria-label',permissionHeading);
      const heading=document.createElement('p');heading.className='merchant-operator-feature-heading';
      heading.textContent=permissionHeading;group.append(heading);
      return group;
    }
    function mountSettings(group,lineUserId,accessVersion){
      const host=document.createElement('div');host.hidden=true;
      settingsMounts.set(lineUserId,{host,accessVersion});group.append(host);
    }
    function syncSettingsForms(){
      for(const [lineUserId,{host,accessVersion}] of settingsMounts){
        const entry=settingsForms.get(lineUserId);
        const form=entry?.accessVersion===accessVersion?entry.form:null;
        if(host.firstChild!==form)host.replaceChildren(...(form?[form]:[]));
        host.hidden=!form;
      }
    }
    function createSettingsForm(item,tenantId,current){
      const fields=document.createElement('fieldset');fields.className='merchant-operator-settings';
      const legend=document.createElement('legend');legend.textContent='設定權限';fields.append(legend);
      const choices=document.createElement('div');choices.className='features merchant-operator-settings-choices';
      const inputs={};
      for(const key of ['memberLineSettings','clientPageTitle']){
        const wrap=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.name=key;input.checked=item.grants?.[key]===true;
        inputs[key]=input;wrap.append(input,document.createTextNode(permissionLabel(key)));choices.append(wrap);
      }
      const save=document.createElement('button');save.type='button';save.className='secondary';
      save.textContent='儲存設定權限';
      const status=document.createElement('p');status.className='merchant-operator-action-note';status.setAttribute('role','status');
      fields.append(choices,save,status);
      save.addEventListener('click',async()=>{
        if(!current()||busy||!fields.isConnected)return;
        busy=true;fields.disabled=true;
        status.textContent='正在儲存設定權限…';
        try{
          const answer=await request('platform.root.merchant-settings.save',{tenantId,targetLineUserId:item.lineUserId,
            expectedVersion:item.grants.version,accessVersion:item.accessVersion,memberLineSettings:inputs.memberLineSettings.checked,
            clientPageTitle:inputs.clientPageTitle.checked});
          if(!current())return;
          item.grants=answer.grants;
          status.textContent='設定權限已儲存。';
        }catch(error){
          if(!current())return;
          if(error.status===409){
            await refresh(true);
            if(panel.open&&selectedTenantId===tenantId)feedback.textContent='權限版本有變，請核對最新權限。';
          }else status.textContent=error.message||'無法儲存設定權限。';
        }finally{busy=false;fields.disabled=false;}
      });
      return fields;
    }
    function clearSettingsForms(){
      settingsEpoch++;settingsForms.clear();syncSettingsForms();
      settingsFeedback.textContent='';
    }
    async function refreshSettingsGrants(tenantId){
      clearSettingsForms();
      if(!tenantId||!panel.open||!state.idToken)return;
      const epoch=settingsEpoch,token=state.idToken;
      const current=()=>state.idToken===token&&panel.open&&selectedTenantId===tenantId&&settingsEpoch===epoch;
      settingsFeedback.textContent='正在讀取設定權限…';
      try{
        const result=await request('platform.root.merchant-settings.list',{tenantId});
        if(!current())return;
        const administrators=Array.isArray(result?.administrators)?result.administrators:[];
        for(const item of administrators){
          settingsForms.set(item.lineUserId,{form:createSettingsForm(item,tenantId,current),accessVersion:item.accessVersion});
        }
        syncSettingsForms();
        settingsFeedback.textContent='';
      }catch(error){if(current())settingsFeedback.textContent=error.message||'無法讀取設定權限。';}
    }
    function updateTenantButtons(){
      for(const button of el('tenantList')?.querySelectorAll('[data-merchant-operator-open]')||[]){
        const mine=operators.filter(item=>item.tenantId===button.dataset.merchantOperatorOpen);
        const pending=mine.filter(item=>item.status==='pending').length;
        const badge=button.querySelector('[data-merchant-operator-pending]');
        if(badge){badge.hidden=pending===0;badge.textContent=pending?'待審 '+pending:'';}
        button.setAttribute('aria-label','一般管理員審核與權限'+(pending?'，待審 '+pending+' 位':'')+'，共 '+mine.length+' 筆申請紀錄');
      }
    }
    function render(){
      list.replaceChildren();settingsMounts.clear();
      if(!selectedTenantId)return;
      const mine=operators.filter(item=>item.tenantId===selectedTenantId);
      counts.textContent='待審核 '+mine.filter(o=>o.status==='pending').length
        +' · 已核准 '+mine.filter(o=>o.status==='active').length
        +' · 已停權 '+mine.filter(o=>o.status==='suspended').length
        +' · 已移除 '+mine.filter(o=>o.status==='removed').length;
      const rows=mine.filter(item=>filter.value==='all'||(filter.value==='current'?item.status!=='removed':item.status===filter.value));
      const showOwner=selectedOwnerId&&['all','current','active'].includes(filter.value);
      if(!rows.length&&!showOwner){
        const empty=document.createElement('p');empty.className='merchant-operator-empty';
        empty.textContent=mine.length===0?'此商家目前沒有一般管理員申請紀錄。':'此商家在所選狀態下沒有管理員。';
        list.append(empty);return;
      }
      const section=document.createElement('section');section.dataset.merchantOperatorTenant=selectedTenantId;
      section.className='merchant-operator-group';list.append(section);
      if(showOwner&&!rows.some(item=>item.lineUserId===selectedOwnerId)){
        const card=document.createElement('details');card.className='merchant-operator-person';
        card.dataset.merchantOwnerLineUserId=selectedOwnerId;
        const summary=document.createElement('summary');
        const identity=document.createElement('span');identity.className='merchant-operator-identity';
        const person=document.createElement('strong');person.textContent='原申請商家管理員';
        const id=document.createElement('small');id.textContent='識別末四碼 '+selectedOwnerId.slice(-4);
        identity.append(person,id);summary.append(identity);
        const content=document.createElement('div');content.className='merchant-operator-person-body';
        // Owner permissions already belong to the merchant feature editor.
        // Use its existing versioned save instead of a second operator grant.
        const grant=document.createElement('button');grant.type='button';grant.className='secondary';
        grant.textContent='調整已核准功能';
        const ownerTenantId=selectedTenantId;
        grant.addEventListener('click',()=>{
          if(busy||!panel.open||selectedTenantId!==ownerTenantId)return;
          const tenant=state.tenants.find(entry=>entry.id===ownerTenantId);
          if(tenant)openGrantDialog(tenant);
        });
        const permissions=createPermissionGroup();mountSettings(permissions,selectedOwnerId,0);
        content.append(grant,permissions);
        card.append(summary,content);section.append(card);
      }
      // The composite merchant + LINE user is authoritative; never review by display name.
      for(const item of rows){
        const card=document.createElement('details');card.className='merchant-operator-person';
        card.dataset.operatorLineUserId=item.lineUserId;
        card.open=item.status==='pending';
        const summary=document.createElement('summary');
        const identity=document.createElement('span');identity.className='merchant-operator-identity';
        const person=document.createElement('strong');person.textContent=item.displayName||'LINE 管理員';
        const role=document.createElement('small');
        role.textContent=(item.role==='operator_admin'?'後台管理員':item.role==='notification_admin'?'通知管理員':'其他')+' · 識別末四碼 '+String(item.lineUserId||'').slice(-4);
        identity.append(person,role);
        const status=document.createElement('span');status.className='merchant-operator-status';
        status.dataset.status=item.status;status.textContent=statuses[item.status]||'狀態待確認';
        summary.append(identity,status);
        const content=document.createElement('div');content.className='merchant-operator-person-body';
        const requested=document.createElement('p');requested.className='hint';
        requested.textContent='申請：'+(item.requestedAt?new Date(item.requestedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'—')
          +' · 審核：'+(item.approvedAt?new Date(item.approvedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'—');
        const permissions=createPermissionGroup();
        const features=document.createElement('div');features.className='features merchant-operator-features';
        features.dataset.operatorGrantOwner=item.lineUserId;
        for(const [key,label] of Object.entries(featureLabels)){
          if(item.tenantFeatures?.[key]!==true)continue;
          const field=document.createElement('label'),input=document.createElement('input');
          input.type='checkbox';input.value=key;input.checked=item.featureGrants?.[key]===true;
          input.disabled=item.status==='removed';field.append(input,document.createTextNode(label));features.append(field);
        }
        if(!features.children.length){
          const unavailable=document.createElement('p');unavailable.className='hint';
          unavailable.textContent='此商家目前未開放可授予的管理功能。';features.append(unavailable);
        }
        const detailFields=document.createElement('fieldset');detailFields.className='merchant-operator-settings';
        const detailLegend=document.createElement('legend');detailLegend.textContent='操作細項';detailFields.append(detailLegend);
        const detailToggle=document.createElement('input');detailToggle.type='checkbox';
        const initialDetailMode=Array.isArray(item.actionGrants);
        detailToggle.checked=initialDetailMode;
        const toggleLabel=document.createElement('label');
        toggleLabel.append(detailToggle,document.createTextNode('自訂操作權限'));
        const detailHelp=document.createElement('p');detailHelp.className='hint';
        detailHelp.textContent='開啟後，已核准功能仍可查看，只能執行下方勾選的操作。';
        const detailChoices=document.createElement('div');detailChoices.className='features merchant-operator-settings-choices';
        const detailInputs=new Map();
        for(const [key,label] of Object.entries(actionLabels)){
          if(item.tenantFeatures?.[key.split('.')[0]]!==true)continue;
          const row=document.createElement('label'),input=document.createElement('input');
          input.type='checkbox';input.value=key;
          input.checked=initialDetailMode&&item.actionGrants.includes(key);
          row.append(input,document.createTextNode(label));detailChoices.append(row);
          detailInputs.set(key,{input,row});
        }
        function syncDetailChoices(){
          const allowed=new Set([...features.querySelectorAll('input:checked')].map(input=>input.value));
          detailChoices.hidden=!detailToggle.checked;
          for(const [key,{input,row}] of detailInputs){
            row.hidden=!allowed.has(key.split('.')[0]);
            input.disabled=row.hidden||!detailToggle.checked;
          }
        }
        detailToggle.addEventListener('change',syncDetailChoices);
        features.addEventListener('change',syncDetailChoices);syncDetailChoices();
        detailFields.append(toggleLabel,detailHelp,detailChoices);
        detailFields.hidden=item.status==='removed';
        const actions=document.createElement('div');actions.className='merchant-operator-actions';
        const note=document.createElement('p');note.className='merchant-operator-action-note';note.setAttribute('role','status');
        const remove=document.createElement('button');remove.type='button';remove.className='secondary merchant-operator-danger';
        remove.textContent='永久移除管理員';remove.dataset.removeMerchantOperator='true';
        remove.addEventListener('click',async()=>{
          if(busy||!panel.open||selectedTenantId!==item.tenantId)return;
          const key=[item.tenantId,item.lineUserId,item.version].join(':');
          if(!pendingPurges.has(key)){
            if(!window.confirm('永久移除「'+(item.displayName||'LINE 管理員')+'」在「'+(item.businessName||item.business)+'」的管理資料？這會清除該商家的申請、權限和通知綁定，不影響其他商家、會員或預約。'))return;
            pendingPurges.set(key,crypto.randomUUID());
          }
          busy=true;const buttons=[...actions.querySelectorAll('button'),reload,close];
          for(const button of buttons)button.disabled=true;
          note.textContent='正在移除管理員…';
          try{
            const result=await request('platform.root.merchant-operator.purge',{
              tenantId:item.tenantId,targetLineUserId:item.lineUserId,expectedVersion:item.version,
              requestId:pendingPurges.get(key),
            });
            if(result?.status!=='removed')throw uncertainError();
            pendingPurges.delete(key);
            operators=operators.filter(row=>row.tenantId!==item.tenantId||row.lineUserId!==item.lineUserId);
            if(item.lineUserId!==selectedOwnerId)settingsForms.delete(item.lineUserId);
            render();updateTenantButtons();
            feedback.textContent='已永久移除此商家的管理員資料。';
          }catch(error){
            if([404,409].includes(error.status)){
              pendingPurges.delete(key);await refresh(true).catch(()=>{});
              feedback.textContent='名單可能已更新，請重新確認後再操作。';
            }else note.textContent=error.message||'移除結果尚未確認，請重試同一操作。';
          }finally{busy=false;for(const button of buttons)button.disabled=false;}
        });
        if(item.status!=='removed'){
          const approve=document.createElement('button');approve.type='button';
          approve.textContent=item.status==='active'?'更新核准功能':'核准所選功能';
          const suspend=document.createElement('button');suspend.type='button';suspend.className='secondary';suspend.textContent='停權';
          async function save(decision){
            if(busy||!panel.open||selectedTenantId!==item.tenantId)return;
            const selected=Object.fromEntries([...features.querySelectorAll('input:checked')].map(input=>[input.value,true]));
            if(decision==='active'&&!Object.keys(selected).length){note.textContent='請勾選至少一項此商家已開放的功能。';return;}
            if(decision==='suspended'&&!window.confirm('確定停權此管理員？後台權限與通知綁定會立即失效。'))return;
            busy=true;for(const button of [approve,suspend,remove,reload,close])button.disabled=true;
            for(const input of features.querySelectorAll('input'))input.disabled=true;
            detailFields.disabled=true;
            note.textContent='正在確認權限異動…';
            try{
              await request('platform.root.merchant-operator.review',{
                tenantId:item.tenantId,targetLineUserId:item.lineUserId,expectedVersion:item.version,
                decision,...(decision==='active'?{features:selected,
                  ...(detailToggle.checked?{actionGrants:[...detailInputs].filter(([,field])=>field.input.checked&&!field.input.disabled).map(([key])=>key)}
                    :initialDetailMode?{actionGrants:null}:{})
                }:{})
              });
              await refresh(true);
              feedback.textContent=decision==='suspended'?'已停權該管理員，其權限已撤銷。':'功能授權已更新，請該管理員重新登入。';
            }catch(error){
              if(error.status===409){
                await refresh(true).catch(()=>{});
                feedback.textContent='名單版本已變動，請重新確認最新權限後操作。';
              }else{
                note.textContent=error.message||'操作結果尚未確認，請更新名單確認，避免重複送出。';
              }
            }finally{
              busy=false;for(const button of [approve,suspend,remove,reload,close])button.disabled=false;
              for(const input of features.querySelectorAll('input'))input.disabled=false;
              detailFields.disabled=false;
            }
          }
          approve.addEventListener('click',()=>void save('active'));
          suspend.addEventListener('click',()=>void save('suspended'));
          actions.append(approve,suspend);
        }else{
          const removed=document.createElement('p');removed.className='hint';
          removed.textContent='已移除；必須透過此商家 LIFF 重新申請並經總管理員核准。';
          actions.append(removed);
        }
        actions.append(remove);
        permissions.append(features,detailFields);
        if(item.lineUserId===selectedOwnerId){
          if(showOwner)mountSettings(permissions,item.lineUserId,0);
        }else if(item.status==='active'&&item.role==='operator_admin'){
          mountSettings(permissions,item.lineUserId,item.version);
        }
        content.append(requested,permissions,actions,note);
        card.append(summary,content);section.append(card);
      }
      syncSettingsForms();
    }
    async function refresh(force=false){
      if((busy&&!force)||!state.idToken)return;
      busy=true;reload.disabled=true;feedback.textContent='正在讀取管理員審核情況…';
      try{
        const result=await request('platform.root.merchant-operator.list');
        if(!state.idToken){operators=[];list.replaceChildren();return;}
        operators=Array.isArray(result.operators)?result.operators:[];
        updateTenantButtons();
        if(panel.open){clearSettingsForms();render();void refreshSettingsGrants(selectedTenantId);}
        feedback.textContent='已更新管理員名單。';
      }catch(error){feedback.textContent=error.message||'無法讀取一般管理員審核紀錄。';}
      finally{busy=false;reload.disabled=false;}
    }
    openMerchantOperatorReview=tenant=>{
      if(!state.idToken||!tenant?.id||panel.open)return;
      selectedTenantId=tenant.id;selectedOwnerId=tenant.ownerLineUserId||'';
      clearSettingsForms();
      merchantName.textContent=tenant.name+' · 僅管理此商家的申請與權限';
      filter.value='current';
      feedback.textContent='';
      render();
      panel.showModal();
      if(!operators.length)void refresh();else void refreshSettingsGrants(selectedTenantId);
    };
    close.addEventListener('click',()=>{if(!busy)panel.close();});
    panel.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    panel.addEventListener('close',()=>{if(panel.open)return;selectedTenantId='';selectedOwnerId='';clearSettingsForms();feedback.textContent='';});
    filter.addEventListener('change',render);
    reload.addEventListener('click',()=>void refresh());
    refreshMerchantOperatorReview=refresh;
    updateMerchantOperatorTenantButtons=updateTenantButtons;
  }
  installMerchantOperatorReview();
  function resetSecrets() { fields.namedItem('channelAccessToken').value=''; fields.namedItem('channelSecret').value=''; }
  function lock(value) {
    state.busy=value;
    for (const node of form.querySelectorAll('input,button')) node.disabled=value;
  }
  function fill(tenant = null) {
    state.current=tenant;state.pending=null;form.reset();resetSecrets();message('');
    el('tenantDialogTitle').textContent=tenant?'編輯商家設定':'新增商家管理員';
    for (const key of ['name','slug','ownerLineUserId']) fields.namedItem(key).value=tenant?.[key] || '';
    for (const key of ['slug','ownerLineUserId']) fields.namedItem(key).readOnly=Boolean(tenant);
    for (const key of lineKeys) fields.namedItem(key).value=tenant?.line?.[key] || '';
    for (const input of form.querySelectorAll('[data-feature]')) input.checked=tenant?.features?.[input.dataset.feature]===true;
    for (const key of ['channelAccessToken','channelSecret']) fields.namedItem(key).required=!tenant;
    el('credentialHint').textContent=tenant?'憑證已安全保存。兩欄都留空可保留；若要更換，請同時填入新 token 與 secret。':'新增商家時必填；儲存後不會回傳憑證內容。';
    featureRequirements();el('saveTenant').textContent='儲存商家設定';lock(false);
    dialog.showModal();fields.namedItem('name').focus();
  }
  // The period is always read-only outside the Platform owner UI; the server owns expiry writes.
  function renderExpirySummary(container,tenant){
    container.replaceChildren();
    const started=document.createElement('span');
    started.textContent='開通日期：'+window.PlatformExpiryTerm.taipeiDateTime(tenant.createdAt);
    const duration=document.createElement('span');
    const days=window.PlatformExpiryTerm.termDays(tenant.createdAt,tenant.expiresAt);
    duration.textContent='使用期限：'+(days!==null?days+' 天':tenant.expiresAt?'指定到期時間':'無期限');
    const expires=document.createElement('span');
    expires.textContent='到期時間：'+(tenant.expiresAt?window.PlatformExpiryTerm.taipeiDateTime(tenant.expiresAt):'無到期日');
    const daysLeft=window.PlatformExpiryTerm.remainingDays(tenant.expiresAt);
    const remaining=document.createElement('strong');
    remaining.textContent=daysLeft===null?'剩餘天數：無期限':daysLeft===0?'剩餘天數：已到期':'剩餘天數：'+daysLeft+' 天';
    if(daysLeft===0)remaining.className='expired';
    container.append(started,duration,expires,remaining);
  }
  // Names are sourced from the root-authorized qualification list. The LINE
  // user ID remains the immutable account identity, never the display name.
  function adminDisplayName(lineUserId){
    const qualification=state.qualifications.find(item=>item.applicantLineUserId===lineUserId);
    const name=typeof qualification?.displayName==='string'?qualification.displayName.trim():'';
    return name&&name!==lineUserId?name:'名稱待確認';
  }
  const removalDialog=el('merchantRemovalDialog'),removalInput=el('merchantRemovalConfirm');
  const removalSubmit=el('merchantRemovalSubmit');
  let removalTarget=null,removalBusy=false;
  function openMerchantRemoval(tenant){
    if(!removalDialog||removalBusy||merchantEntry)return;
    removalTarget={tenantId:tenant.id,expectedVersion:tenant.version,slug:tenant.slug,requestId:crypto.randomUUID()};
    el('merchantRemovalTarget').textContent='商家：'+tenant.name;
    el('merchantRemovalSlug').textContent=tenant.slug;
    el('merchantRemovalMessage').textContent='';
    removalInput.value='';removalInput.disabled=false;removalSubmit.disabled=true;
    removalSubmit.textContent='永久移除';
    removalDialog.showModal();removalInput.focus();
  }
  removalInput?.addEventListener('input',()=>{
    removalSubmit.disabled=removalBusy||!removalTarget||removalInput.value!==removalTarget.slug;
  });
  el('merchantRemovalCancel')?.addEventListener('click',()=>{if(!removalBusy)removalDialog.close();});
  removalDialog?.addEventListener('cancel',event=>{if(removalBusy)event.preventDefault();});
  removalDialog?.addEventListener('close',()=>{removalTarget=null;});
  el('merchantRemovalForm')?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(removalBusy||!removalTarget||removalInput.value!==removalTarget.slug)return;
    const {slug,tenantId,expectedVersion,requestId}=removalTarget;
    removalBusy=true;removalInput.disabled=removalSubmit.disabled=el('merchantRemovalCancel').disabled=true;
    const status=el('merchantRemovalMessage');status.textContent='正在移除商家，請等候確認…';
    try{
      const result=await request('platform.root.merchant.remove',{tenantId,expectedVersion,requestId,confirmationSlug:slug});
      if(result?.status==='removed'){
        state.tenants=state.tenants.filter(t=>t.id!==tenantId);render();
        removalDialog.close();
        await refresh().catch(()=>{});
        el('platformStatus').textContent='已永久移除商家及其站內資料。';
      }else if(result?.status==='removing'){
        status.textContent='尚有資料待清除。請點選「繼續移除」完成下一批。';
        removalSubmit.textContent='繼續移除';
      }else throw uncertainError();
    }catch(error){
      if(error.code==='PLATFORM_CONFLICT'||error.status===404){
        removalDialog.close();await refresh().catch(()=>{});
        el('platformStatus').textContent='商家狀態已變動，請重新確認名單。';
      }else{
        status.textContent=error.message||'結果尚未確認，請重試同一操作。';
        removalSubmit.textContent='重試移除';
      }
    }finally{
      removalBusy=false;removalInput.disabled=el('merchantRemovalCancel').disabled=false;
      removalSubmit.disabled=!removalDialog.open||!removalTarget||removalInput.value!==removalTarget.slug;
    }
  });
  function render() {
    const list=el('tenantList');list.replaceChildren();
    if (!state.tenants.length) {const p=document.createElement('p');p.className='empty';p.textContent='尚無已審核的一般管理員。請從申請清單勾選功能並審核。';list.append(p);return;}
    for (const tenant of state.tenants) {
      const card=document.createElement('article');card.className='tenant-card';
      const badge=document.createElement('span');badge.className='badge';badge.textContent=tenant.status==='suspended'?'已停用':tenant.expired?'使用期限已到':tenant.onboarding?.adminReady?'已核准・可立即使用'
        :tenant.onboarding?.configurationComplete?'設定齊全・待平台開通':'已核准・待 LINE 設定';
      const title=document.createElement('h3');title.textContent=tenant.name;
      const info=document.createElement('p');info.textContent=`${tenant.slug} · 管理員：${adminDisplayName(tenant.ownerLineUserId)} · LINE User ID：${tenant.ownerLineUserId}`;
      const featureList=document.createElement('div');featureList.className='tenant-features';
      for (const [key,label] of visibleFeatureEntries(state.features)) if (tenant.features[key]) {const tag=document.createElement('span');tag.textContent=permissionLabel(key,label);featureList.append(tag);}
      if (!featureList.childNodes.length) featureList.textContent='尚未開放任何功能';
      const footer=document.createElement('footer');
      footer.className='tenant-card-actions';
      const actionGroup=(label,className)=>{
        const group=document.createElement('div');group.className=className;
        group.setAttribute('role','group');group.setAttribute('aria-label',label);
        footer.append(group);return group;
      };
      if(!merchantEntry&&rootCanEnterMerchant&&tenant.status==='active'&&!tenant.expired&&tenant.onboarding?.adminReady===true){
        const entryGroup=actionGroup('總管理員檢視','tenant-settings-actions');
        const surfaces=[['admin','管理商家（檢視）']];
        if(tenant.features?.booking===true&&tenant.features?.frontdesk===true)surfaces.push(['frontdesk','櫃檯設定（檢視）']);
        for(const [surface,label] of surfaces){
          const entry=document.createElement('a');
          entry.href=merchantBridgeHref(surface,tenant.slug);entry.textContent=label;
          entryGroup.append(entry);
        }
      }
      const settings=actionGroup('商家設定','tenant-settings-actions');
      const lifecycle=actionGroup('商家狀態與移除','tenant-lifecycle-actions');
      const managerButton=document.createElement('button');managerButton.type='button';managerButton.className='secondary merchant-operator-entry';
      managerButton.dataset.merchantOperatorOpen=tenant.id;
      managerButton.append(document.createTextNode('一般管理員審核與權限'));
      const pendingBadge=document.createElement('span');pendingBadge.className='merchant-operator-pending-badge';
      pendingBadge.dataset.merchantOperatorPending='';pendingBadge.hidden=true;managerButton.append(pendingBadge);
      managerButton.addEventListener('click',()=>openMerchantOperatorReview(tenant));settings.append(managerButton);
      const rootLineButton=document.createElement('button');rootLineButton.type='button';rootLineButton.className='secondary';rootLineButton.textContent='設定 LINE 登入與通知';rootLineButton.addEventListener('click',()=>openRootLineDialog(tenant));settings.append(rootLineButton);
      const edit=document.createElement('button');edit.type='button';edit.textContent='調整開放功能';edit.addEventListener('click',()=>openGrantDialog(tenant));settings.append(edit);
      const expiry=document.createElement('button');expiry.type='button';expiry.className='secondary';expiry.textContent='設定使用期限';
      expiry.addEventListener('click',()=>openExpiryDialog(tenant));settings.append(expiry);
      const access=document.createElement('button');access.type='button';access.className='secondary';
      const suspended=tenant.status==='suspended';access.textContent=suspended?'復權':'停用商家';let pending=null,working=false;
      access.addEventListener('click',async()=>{
        if(working)return;
        if(!pending&&!window.confirm(suspended?`復權「${tenant.name}」？期限與功能授權維持原設定，管理員須重新使用 LINE 登入。`:`停用「${tenant.name}」？管理員與用戶會立即失去使用資格。`))return;
        if(!pending)pending={tenantId:tenant.id,expectedVersion:tenant.version,requestId:crypto.randomUUID()};
        working=true;for(const button of footer.querySelectorAll('button'))button.disabled=true;
        try{
          await request(suspended?'platform.tenant.resume':'platform.tenant.suspend',pending);
          pending=null;await refresh();el('platformStatus').textContent=suspended?'已復權，請重新使用 LINE 登入；既有期限與授權維持不變。':'商家已停用，舊憑證已撤銷。';
        }catch(error){
          el('platformStatus').textContent=error.message;
          if(error.uncertain){access.textContent='重試相同'+(suspended?'復權':'停用')+'操作';}
          else{pending=null;await refresh().catch(()=>{});}
        }finally{working=false;access.disabled=false;if(!pending)for(const button of footer.querySelectorAll('button'))button.disabled=false;}
      });lifecycle.append(access);
      if(!merchantEntry){
        const remove=document.createElement('button');remove.type='button';remove.className='secondary merchant-operator-danger';
        remove.textContent='永久移除商家';remove.dataset.removeMerchant=tenant.id;
        remove.addEventListener('click',()=>openMerchantRemoval(tenant));lifecycle.append(remove);
      }
      const expiryInfo=document.createElement('div');expiryInfo.className='tenant-expiry-summary';
      renderExpirySummary(expiryInfo,tenant);
      const setup=document.createElement('p');
      const onboarding=tenant.onboarding;
      setup.textContent=tenant.status==='suspended'?'已停用；管理員與用戶均不可使用。':tenant.expired?'使用期限已到；請由總管理員調整期限，延長後須重新登入。':onboarding?.adminReady?'已核准功能已開通，管理員可設定業務內容並分享專屬用戶連結。'
        :onboarding?.configurationComplete?'LINE 設定已完整保存；下一步由平台完成商家專屬服務與 LINE 實測。目前管理業務與用戶端尚未開放。'
        :'審核已通過；管理端登入與通知由總管理員設定，一般管理員可完成各項已核准的會員功能設定。';
      card.append(badge,title,info,featureList,expiryInfo,setup,footer);list.append(card);
    }
    updateMerchantOperatorTenantButtons();
  }
  const rootDeskForm=el('rootDefaultFrontdeskForm');
  let rootDeskData=null,rootDeskBusy=false,rootDeskPending=null,rootDeskEpoch=0;
  function clearRootDesk(){
    rootDeskEpoch++;
    rootDeskData=null;rootDeskBusy=false;rootDeskPending=null;
    rootDeskForm?.reset();
    if(el('rootDefaultFrontdeskSave')) {
      el('rootDefaultFrontdeskSave').disabled=true;
      el('rootDefaultFrontdeskSave').textContent='儲存預設櫃檯通知';
      for(const id of ['rootDefaultFrontdeskEnabled','rootDefaultFrontdeskChannel','rootDefaultFrontdeskToken','rootDefaultFrontdeskReload'])el(id).disabled=false;
      el('rootDefaultFrontdeskStatus').textContent='';
    }
  }
  function showRootDesk(data){
    rootDeskData=data;
    el('rootDefaultFrontdeskEnabled').checked=data.enabled===true;
    el('rootDefaultFrontdeskChannel').value=data.messagingChannelId||'';
    el('rootDefaultFrontdeskToken').value='';
    el('rootDefaultFrontdeskSave').disabled=false;
    el('rootDefaultFrontdeskStatus').textContent=data.enabled?'已開啟：'+data.oaId:'目前未開啟預設櫃檯通知。';
  }
  async function loadRootDesk(){
    if(!rootDeskForm||rootDeskBusy||rootDeskPending||!state.idToken)return;
    const epoch=rootDeskEpoch;
    rootDeskBusy=true;
    try{
      const result=await request('platform.root.default-frontdesk.get');
      if(epoch===rootDeskEpoch)showRootDesk(result);
    }catch(error){
      if(epoch===rootDeskEpoch)el('rootDefaultFrontdeskStatus').textContent='無法讀取預設櫃檯通知：'+error.message;
    }finally{if(epoch===rootDeskEpoch)rootDeskBusy=false;}
  }
  el('rootDefaultFrontdeskReload')?.addEventListener('click',()=>{
    const token=el('rootDefaultFrontdeskToken');
    const edited=rootDeskData&&(el('rootDefaultFrontdeskEnabled').checked!==(rootDeskData.enabled===true)||
      el('rootDefaultFrontdeskChannel').value.trim()!==(rootDeskData.messagingChannelId||''));
    if((token.value||edited)&&!window.confirm('捨棄尚未儲存的通知設定？'))return;
    void loadRootDesk();
  });
  rootDeskForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!rootDeskData||rootDeskBusy||!state.idToken)return;
    const enabled=el('rootDefaultFrontdeskEnabled'),channel=el('rootDefaultFrontdeskChannel'),token=el('rootDefaultFrontdeskToken');
    const button=el('rootDefaultFrontdeskSave'),reload=el('rootDefaultFrontdeskReload'),status=el('rootDefaultFrontdeskStatus');
    if(!rootDeskPending){
      if(enabled.checked&&!/^[0-9]{5,30}$/.test(channel.value.trim())){status.textContent='請輸入 Messaging API Channel ID。';return;}
      if(enabled.checked&&(!rootDeskData.hasChannelAccessToken||channel.value.trim()!==rootDeskData.messagingChannelId)&&!token.value.trim()){
        status.textContent='首次設定或更換 Channel 時，請輸入對應 Token。';return;
      }
      if(rootDeskData.enabled&&(!enabled.checked||channel.value.trim()!==rootDeskData.messagingChannelId)&&
        !confirm('這會暫停原預設通知；換官方帳號後，已選用的商家櫃檯人員需重新驗證。確定繼續？'))return;
      rootDeskPending={enabled:enabled.checked,messagingChannelId:channel.value.trim(),channelAccessToken:enabled.checked?token.value.trim():'',
        requestId:crypto.randomUUID(),expectedVersion:rootDeskData.version};
    }
    const epoch=rootDeskEpoch;
    rootDeskBusy=true;
    for(const input of [enabled,channel,token,button,reload])input.disabled=true;
    status.textContent='正在驗證並儲存預設通知…';
    try{
      const result=await request('platform.root.default-frontdesk.save',rootDeskPending);
      if(epoch===rootDeskEpoch){rootDeskPending=null;showRootDesk(result);}
    }catch(error){
      if(epoch===rootDeskEpoch){
        const uncertain=error.uncertain||error.status>=500;
        status.textContent=uncertain?'尚未確認儲存結果，請重試同一次操作。':error.message;
        if(!uncertain)rootDeskPending=null;
      }
    }finally{
      if(epoch===rootDeskEpoch){
        rootDeskBusy=false;
        button.disabled=false;
        button.textContent=rootDeskPending?'重試相同儲存操作':'儲存預設櫃檯通知';
        for(const input of [enabled,channel,token,reload])input.disabled=Boolean(rootDeskPending);
      }
    }
  });

  // The unscoped /admin/ entrance has one ROOT-owned global LIFF.
  // It never modifies a merchant's LINE settings or the Platform root LIFF.
  const globalLoginForm=el('globalAdminLoginForm');
  let globalLoginSaved=null,globalLoginPending=null,globalLoginBusy=false;
  function showGlobalLogin(data){
    globalLoginSaved=data;
    if(!globalLoginPending){
      el('globalAdminLoginId').value=data.adminLiffId;
      el('globalAdminLoginSave').disabled=false;
    }
    el('globalAdminLoginCurrent').textContent='目前設定：'+data.adminLiffId+' · 版本 '+data.version;
  }
  async function loadGlobalLogin(){
    const data=await request('platform.admin-login.public');
    if(!/^\d{10}-[A-Za-z0-9_-]+$/.test(data?.adminLiffId||'')
      ||!Number.isSafeInteger(data.version)||data.version<1)throw Error('共用 LIFF 資料不完整。');
    showGlobalLogin(data);return data;
  }
  globalLoginForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(globalLoginBusy||!globalLoginSaved||!state.idToken)return;
    const input=el('globalAdminLoginId'),button=el('globalAdminLoginSave'),message=el('globalAdminLoginMessage');
    if(!globalLoginPending){
      input.value=input.value.trim();
      if(!input.reportValidity())return;
      if(input.value.startsWith(String(state.config.platformLiffId||'').split('-')[0]+'-')){
        message.textContent='共用管理端不能使用總管理端的 Login Channel。';return;
      }
      if(input.value===globalLoginSaved.adminLiffId){
        message.textContent='此 LIFF 已是目前設定，無須重複儲存。';return;
      }
      if(!window.confirm('確認更換未指定商家的 /admin/ 共用登入 LIFF？請先在 LINE Developers 將 Endpoint URL 設為本站 /admin/；商家專屬設定不會變更。'))return;
      globalLoginPending={requestId:crypto.randomUUID(),expectedVersion:globalLoginSaved.version,adminLiffId:input.value};
    }
    globalLoginBusy=true;input.disabled=true;button.disabled=true;el('globalAdminLoginReload').disabled=true;
    message.textContent='正在儲存共用管理端 LIFF…';
    try{
      const data=await request('platform.root.admin-login.save',globalLoginPending);
      globalLoginPending=null;showGlobalLogin(data);
      message.textContent='共用登入 LIFF 已更新。請使用新 LIFF 開啟 /admin/ 驗收；總管理端 LIFF 保持不變。';
    }catch(error){
      if(!error.uncertain)globalLoginPending=null;
      message.textContent=error.uncertain
        ?'儲存結果尚未確認，請使用相同操作識別碼重試。'
        :error.status===409?'版本已變更，請重新讀取再修改。':'儲存失敗：'+error.message;
    }finally{
      globalLoginBusy=false;
      input.disabled=Boolean(globalLoginPending);
      button.disabled=!globalLoginSaved;
      button.textContent=globalLoginPending?'重試相同儲存操作':'儲存共用登入 LIFF';
      el('globalAdminLoginReload').disabled=Boolean(globalLoginPending);
    }
  });
  el('globalAdminLoginReload')?.addEventListener('click',async()=>{
    if(globalLoginBusy||globalLoginPending)return;
    try{await loadGlobalLogin();el('globalAdminLoginMessage').textContent='已重新讀取最新設定。';}
    catch(error){el('globalAdminLoginMessage').textContent='讀取失敗：'+error.message;}
  });
  const rootLineDialog=el('rootLineDialog'),rootLineForm=el('rootLineForm');
  let rootLineTenant=null,rootLinePending=null,rootLineBusy=false,rootLineUnknown=false;
  const assignedRootEndpoint=tenant=>state.adminLineEndpoints.find(item=>item.tenantId===tenant.id)?.url||'';
  function rootNoticeFields(){
    const mode=rootLineForm.elements.namedItem('notificationMode').value;
    const channel=rootLineForm.elements.namedItem('notificationChannelId');
    const token=rootLineForm.elements.namedItem('channelAccessToken');
    const recipientChannel=rootLineForm.elements.namedItem('recipientLoginChannelId');
    const recipientLiff=rootLineForm.elements.namedItem('recipientLoginLiffId');
    const login=rootLineForm.elements.namedItem('adminChannelId');
    const adminLiff=rootLineForm.elements.namedItem('adminLiffId');
    recipientChannel.required=recipientLiff.required=mode==='custom';
    recipientChannel.disabled=recipientLiff.disabled=mode!=='custom';
    adminLiff.setCustomValidity(adminLiff.value && login.value && !adminLiff.value.startsWith(login.value+'-')
      ?'管理端 LIFF ID 必須屬於指定 Login Channel。':'');
    recipientLiff.setCustomValidity(mode==='custom' && recipientLiff.value
      && recipientChannel.value && !recipientLiff.value.startsWith(recipientChannel.value+'-')
      ?'通知驗證 LIFF ID 必須屬於指定 Login Channel。':'');
    channel.disabled=mode==='disabled';
    channel.required=mode==='custom';
    token.disabled=mode==='disabled';
    const prev=rootLineTenant?.moduleLine?.booking?.notifications?.admin;
    token.required=mode==='custom'&&(prev?.mode!=='custom'||prev?.channelId!==channel.value);
  }
  let rootLineOpenSequence=0;
  async function openRootLineDialog(tenant){
    const sequence=++rootLineOpenSequence;
    let endpoint=assignedRootEndpoint(tenant),loadError='';
    // Reload the authoritative root assignments on every open: another
    // operator may have changed one tenant since the prior account refresh.
    {
      try{
        const assignment=await request('platform.root.admin-line.assignments');
        if(sequence!==rootLineOpenSequence)return;
        state.adminLineAssignments=assignment.assignments||[];
        state.adminLineEndpoints=assignment.endpoints||[];
        state.adminNoticeLogins=assignment.recipientLogins||[];
        endpoint=assignedRootEndpoint(tenant);
      }catch(error){
        loadError='：'+error.message;
      }
    }
    if(sequence!==rootLineOpenSequence)return;
    rootLineTenant=tenant;rootLinePending=null;rootLineBusy=false;rootLineUnknown=false;
    rootLineForm.reset();el('rootLineMerchant').textContent=tenant.name+' · '+tenant.slug;
    el('rootLineEndpoint').value=endpoint;
    el('rootLineCopyEndpoint').disabled=!endpoint;
    const assigned=state.adminLineAssignments.find(item=>item.tenant_id===tenant.id);
    rootLineForm.elements.namedItem('adminChannelId').value=assigned?.login_channel_id||tenant.line?.adminChannelId||'';
    const loginId=rootLineForm.elements.namedItem('adminChannelId').value;
    rootLineForm.elements.namedItem('adminLiffId').value=tenant.line?.adminLiffId?.startsWith(loginId+'-')?tenant.line.adminLiffId:'';
    const recipient=state.adminNoticeLogins.find(item=>item.tenant_id===tenant.id);
    rootLineForm.elements.namedItem('recipientLoginChannelId').value=recipient?.login_channel_id||'';
    rootLineForm.elements.namedItem('recipientLoginLiffId').value=recipient?.login_liff_id||'';
    const existing=tenant.moduleLine?.booking?.notifications?.admin;
    rootLineForm.elements.namedItem('notificationMode').value=existing?.mode==='custom'?'custom':'disabled';
    rootLineForm.elements.namedItem('notificationChannelId').value=existing?.channelId||'';
    rootLineForm.elements.namedItem('channelAccessToken').value='';
    const allowed=tenant.features?.booking===true;
    rootLineForm.elements.namedItem('notificationMode').disabled=!allowed;
    if(!allowed)rootLineForm.elements.namedItem('notificationMode').value='disabled';
    rootNoticeFields();
    el('rootLineMessage').textContent=!endpoint
      ?'無法取得伺服器核發的正式 HTTPS Endpoint，請重新整理或檢查部署環境，暫不允許儲存'+loadError+'。'
      :allowed?'總管理員將完成登入 Channel、管理端 LIFF、通知通道及通知驗證入口。若設定新 Provider，請先確認既有管理員可重新登入。':'此商家未核准預約，管理員通知保持停用。';
    el('rootLineSave').disabled=!endpoint;el('rootLineSave').textContent='儲存登入與通知配置';
    rootLineDialog.showModal();
  }
  function rootLineFieldChanged(event){
    if(rootLineBusy)return;
    const job=rootLinePending,name=event.target?.name;
    if(!job){rootNoticeFields();return;}
    const staged={adminChannelId:'adminChannelId',notificationMode:'notificationMode',
      notificationChannelId:'notificationChannelId',channelAccessToken:'channelAccessToken'};
    if(rootLineUnknown || (job.stageDone && Object.hasOwn(staged,name))){
      // An uncertain write must be resolved with the SAME idempotency key;
      // a committed stage must never be silently replayed with an old version.
      const previous=job[name]??'';
      if(name && Object.hasOwn(job,name))event.target.value=previous;
      el('rootLineMessage').textContent=rootLineUnknown
        ?'上一筆操作回應不確定，請先重試相同操作，不可修改資料。'
        :'登入及通知通道已先行儲存。請完成 LIFF 驗證，若需修改通道請完成本次流程後重新開啟。';
      rootNoticeFields();return;
    }
    if(!job.stageDone){rootLinePending=null;rootNoticeFields();return;}
    if(name==='adminLiffId'&&!job.confirmDone){
      const value=event.target.value.trim();
      if(job.adminLiffId!==value){job.adminLiffId=value;job.confirmRequestId=crypto.randomUUID();}
    }else if(job.confirmDone&&!job.recipientDone&&job.notificationMode==='custom'
      &&(name==='recipientLoginChannelId'||name==='recipientLoginLiffId')){
      const value=event.target.value.trim();
      if(job[name]!==value){job[name]=value;job.recipientRequestId=crypto.randomUUID();}
    }else if(name && Object.hasOwn(job,name)){
      event.target.value=job[name]??'';
      el('rootLineMessage').textContent='此階段已完成，不能修改；請完成其餘設定後重新開啟。';
    }
    rootNoticeFields();
  }
  rootLineForm?.addEventListener('input',rootLineFieldChanged);
  rootLineForm?.addEventListener('change',rootLineFieldChanged);
  el('rootLineCopyEndpoint')?.addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(el('rootLineEndpoint').value);el('rootLineMessage').textContent='Endpoint URL 已複製。';}
    catch{el('rootLineMessage').textContent='無法自動複製，請手動複製上方網址。';}
  });
  rootLineForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(rootLineBusy||!rootLineTenant||!assignedRootEndpoint(rootLineTenant))return;
    rootNoticeFields();
    if(!rootLinePending&&!rootLineForm.reportValidity())return;
    const nextField=rootLinePending?.stageDone&&!rootLinePending.confirmDone
      ?rootLineForm.elements.namedItem('adminLiffId'):null;
    if(nextField&&!nextField.reportValidity())return;
    if(rootLinePending?.confirmDone&&!rootLinePending.recipientDone
      &&rootLinePending.notificationMode==='custom'){
      for(const name of ['recipientLoginChannelId','recipientLoginLiffId'])
        if(!rootLineForm.elements.namedItem(name).reportValidity())return;
    }
    const field=name=>rootLineForm.elements.namedItem(name).value.trim();
    if(!rootLinePending){
      rootLinePending={
        tenantId:rootLineTenant.id,expectedVersion:rootLineTenant.version,
        requestId:crypto.randomUUID(),adminChannelId:field('adminChannelId'),
        adminLiffId:field('adminLiffId'),notificationMode:field('notificationMode'),
        notificationChannelId:field('notificationMode')==='custom'?field('notificationChannelId'):null,
        channelAccessToken:field('notificationMode')==='custom'?field('channelAccessToken'):'',
        recipientLoginChannelId:field('notificationMode')==='custom'?field('recipientLoginChannelId'):'',
        recipientLoginLiffId:field('notificationMode')==='custom'?field('recipientLoginLiffId'):'',
        confirmRequestId:crypto.randomUUID(),recipientRequestId:crypto.randomUUID(),
        stageDone:false,confirmDone:false,recipientDone:false
      };
    }
    rootLineBusy=true;el('rootLineSave').disabled=true;
    const job=rootLinePending;
    el('rootLineMessage').textContent='正在驗證並儲存商家管理員 LINE 配置…';
    try{
      if(!job.stageDone){
        const {tenantId,expectedVersion,requestId,adminChannelId,
          notificationMode,notificationChannelId,channelAccessToken}=job;
        const result=await request('platform.root.admin-line.save',{
          tenantId,expectedVersion,requestId,adminChannelId,
          notificationMode,notificationChannelId,channelAccessToken
        });
        job.expectedVersion=result.tenant.version;
        job.stageDone=true;
      }
      if(!job.confirmDone){
        const result=await request('platform.root.admin-line.confirm',{
          tenantId:job.tenantId,expectedVersion:job.expectedVersion,
          requestId:job.confirmRequestId,adminLiffId:job.adminLiffId
        });
        job.expectedVersion=result.tenant.version;
        job.confirmDone=true;
      }
      if(job.notificationMode==='custom'&&!job.recipientDone){
        const result=await request('platform.root.notification-recipient.save',{
          tenantId:job.tenantId,expectedVersion:job.expectedVersion,
          requestId:job.recipientRequestId,
          loginChannelId:job.recipientLoginChannelId,
          loginLiffId:job.recipientLoginLiffId
        });
        job.expectedVersion=result.version;
        job.recipientDone=true;
      }
      rootLinePending=null;rootLineUnknown=false;
      const [_,assignment]=await Promise.all([
        refresh(),request('platform.root.admin-line.assignments')]);
      state.adminLineAssignments=assignment.assignments||[];
      state.adminLineEndpoints=assignment.endpoints||[];
      state.adminNoticeLogins=assignment.recipientLogins||[];
      rootLineDialog.close();
      el('platformStatus').textContent='總管理員已設定管理端 LIFF 與通知通道。一般管理員僅需綁定自己的收件者並傳送測試。';
    }catch(error){
      rootLineUnknown=Boolean(error.uncertain);
      el('rootLineMessage').textContent=error.uncertain
        ?'儲存結果尚未確認。請按「重試相同操作」繼續，系統會保留本次操作識別碼。'
        :'設定未完全完成：'+error.message+'。保留已成功的階段，請修正設定或重新整理後再試。';
      // Preserve the complete job on any partial write to prevent repeating
      // previously committed stages with a mismatched tenant version.
      if(!job.stageDone&&!error.uncertain)rootLinePending=null;
    }finally{
      rootLineBusy=false;el('rootLineSave').disabled=false;
      el('rootLineSave').textContent=rootLinePending?'重試相同操作':'儲存登入與通知配置';
    }
  });
  el('rootLineCancel')?.addEventListener('click',()=>{
    if(!rootLineBusy&&!rootLinePending)rootLineDialog.close();
  });
  rootLineDialog?.addEventListener('cancel',event=>{
    if(rootLineBusy||rootLinePending)event.preventDefault();
  });
  const expiryDialog=el('expiryDialog'),expiryForm=el('expiryForm');
  const expiryTerm=window.PlatformExpiryTerm;
  let expiryTenant=null,expiryPending=null,expiryBusy=false;
  function expiryMode(){return expiryForm.querySelector('input[name="expiryMode"]:checked')?.value||'unlimited';}
  function selectedExpiry(){
    if(expiryMode()==='unlimited')return null;
    if(expiryMode()==='term')return expiryTerm.termExpiry(expiryTenant?.createdAt,Number(el('expiryDays').value));
    const value=el('expiryAt').value;
    if(!value)throw new RangeError('INVALID_EXPIRY');
    const end=new Date(value+':00+08:00');
    if(!Number.isFinite(end.getTime()))throw new RangeError('INVALID_EXPIRY');
    return end.toISOString();
  }
  function updateExpiryPreview(){
    const mode=expiryMode();
    el('expiryTermFields').hidden=mode!=='term';
    el('expiryStartHint').hidden=mode!=='term';el('expiryDaysHint').hidden=mode!=='term';
    el('expiryExactFields').hidden=mode!=='exact';
    el('expiryDays').disabled=mode!=='term';el('expiryDays').required=mode==='term';
    el('expiryAt').disabled=mode!=='exact';el('expiryAt').required=mode==='exact';
    let value;
    try{value=selectedExpiry();}
    catch{el('expiryComputedAt').textContent='請填寫有效期限';el('expiryRemainingDays').textContent='—';return;}
    const remaining=expiryTerm.remainingDays(value);
    el('expiryComputedAt').textContent=value?expiryTerm.taipeiDateTime(value)+'（台灣時間）':'無到期日';
    el('expiryRemainingDays').textContent=remaining===null?'無期限':remaining===0?'已到期':'剩餘 '+remaining+' 天';
  }
  function openExpiryDialog(tenant){
    expiryTenant=tenant;expiryPending=null;expiryBusy=false;
    for(const input of expiryForm.querySelectorAll('input'))input.disabled=false;
    for(const button of expiryForm.querySelectorAll('button'))button.disabled=false;
    el('saveExpiry').textContent='儲存使用期限';
    el('expiryDescription').textContent=tenant.name+' · '+tenant.slug;
    el('expiryStartedAt').value=expiryTerm.taipeiDateTime(tenant.createdAt)+'（台灣時間）';
    const days=expiryTerm.termDays(tenant.createdAt,tenant.expiresAt);
    el('expiryDays').value=days||30;
    el('expiryAt').value=tenant.expiresAt?new Date(Date.parse(tenant.expiresAt)+8*3600000).toISOString().slice(0,16):'';
    const mode=!tenant.expiresAt?'unlimited':days?'term':'exact';
    expiryForm.querySelector('input[name="expiryMode"][value="'+mode+'"]').checked=true;
    el('expiryMessage').textContent='';updateExpiryPreview();expiryDialog.showModal();
  }
  expiryForm.querySelectorAll('input[name="expiryMode"]').forEach(input=>input.addEventListener('change',()=>{if(!expiryBusy&&!expiryPending)updateExpiryPreview();}));
  for(const id of ['expiryDays','expiryAt'])el(id)?.addEventListener('input',()=>{if(!expiryBusy&&!expiryPending)updateExpiryPreview();});
  expiryForm.addEventListener('submit',async event=>{
    event.preventDefault();if(expiryBusy||!expiryTenant)return;
    if(!expiryPending){
      if(!expiryForm.reportValidity())return;
      let expiresAt;
      try{expiresAt=selectedExpiry();}
      catch{el('expiryMessage').textContent='請輸入有效的期限天數或到期時間。';return;}
      if(!window.confirm('更新「'+expiryTenant.name+'」的使用期限？'+(expiresAt?' 到期即停止管理員與用戶存取。':' 將設定為無到期日。')))return;
      expiryPending={tenantId:expiryTenant.id,expectedVersion:expiryTenant.version,requestId:crypto.randomUUID(),expiresAt};
    }
    expiryBusy=true;for(const node of expiryForm.querySelectorAll('input,button'))node.disabled=true;
    el('expiryMessage').textContent='正在更新使用期限…';
    try{
      await request('platform.tenant.expiry.save',expiryPending);expiryPending=null;await refresh();expiryDialog.close();
      el('platformStatus').textContent='使用期限已更新；停用狀態與功能授權維持原設定。';
    }catch(error){
      el('expiryMessage').textContent=error.message;
      if(error.uncertain){el('saveExpiry').textContent='重試相同期限操作';el('saveExpiry').disabled=false;}
      else{expiryPending=null;for(const node of expiryForm.querySelectorAll('input,button'))node.disabled=false;updateExpiryPreview();}
    }finally{expiryBusy=false;}
  });
  el('closeExpiry').addEventListener('click',()=>{if(!expiryBusy&&!expiryPending)expiryDialog.close();});
  expiryDialog.addEventListener('cancel',event=>{if(expiryBusy||expiryPending)event.preventDefault();});
  // The version flag coordinates presentation only. Every request is authorized by the server.
  let qualificationPending=null,qualificationBusy=false,merchantApplicationPending=null,merchantApplicationTarget=null,merchantApplicationBusy=false;
  let reviewPending=null,reviewSelection=null,reviewBusy=false;
  function clearPrivateMerchant(){
    const simple=el('merchantSimpleLine');
    if(simple?.dataset.mounted==='true'){window.BusinessLineSettings?.clear();delete simple.dataset.mounted;simple.hidden=true;}
    state.merchant=null;state.merchantPending=null;merchantDirty=false;latestMine=null;
    const settings=el('merchantLineForm');
    if(settings)for(const input of settings.querySelectorAll('input'))input.value='';
    el('merchantTitleForm')?.reset();
    if(el('merchantTitleStatus'))el('merchantTitleStatus').textContent='';
    titleDirty=false;titlePending=null;titleSaving=false;
    for(const id of ['merchantInfo','merchantReadiness','merchantFeatures','merchantChecklist','merchantFeatureNav','merchantMessage','merchantSyncStatus'])el(id)?.replaceChildren();
    el('merchantLaunchStatus')?.querySelectorAll('[data-business-launch]').forEach(node=>node.remove());
    if(el('merchantWorkspace'))el('merchantWorkspace').hidden=true;
    el('merchantAdminNoticeTest')?.replaceChildren();
    window.MerchantNotificationRecipients?.clear?.();
    const period=el('merchantUsagePeriod');if(period){period.hidden=true;period.replaceChildren();}
    if(el('applicationWorkspace'))el('applicationWorkspace').hidden=true;
    if(el('onboardingJourney'))el('onboardingJourney').hidden=true;
  }

  // Root owns Login Channel and notification credentials. Merchant owners only
  // verify their own recipient and invoke a tenant-scoped send-test operation.
  function renderAdminNoticeTest(root,tenant,send){
    if(!root)return;
    root.replaceChildren();
    const section=document.createElement('section');section.className='business-line-settings';
    section.dataset.adminNotificationTest='true';
    const heading=document.createElement('h3');heading.textContent='管理員接收通知';
    const intro=document.createElement('p');intro.className='hint';
    intro.textContent='管理端登入及通知 Channel 由總管理員設定；本區只驗證收件者身分並傳送測試。';
    const status=document.createElement('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const button=document.createElement('button');button.type='button';button.className='button button-dark';
    button.dataset.adminNotificationTestSend='true';button.textContent='傳送測試給我';
    section.append(heading,intro,status,button);root.append(section);
    const route=tenant?.moduleLine?.booking?.notifications?.admin;
    const ready=tenant?.status==='active'&&!tenant.expired&&tenant?.features?.booking===true
      &&route?.mode==='custom'&&/^\d{5,30}$/.test(route.channelId||'');
    button.disabled=!ready;
    status.textContent=tenant?.features?.booking!==true?'尚未開放預約通知，請由總管理員授權。'
      :route?.mode==='disabled'?'管理員通知已由總管理員停用，無法發送測試。'
      :!ready?'總管理員尚未完成此商家的管理員通知 Channel 設定。'
      :'此商家的管理員通知已設定。確認收件者已綁定後，可傳送測試。';
    if(!ready){window.MerchantNotificationRecipients?.clear?.();return;}
    let pending=null,busy=false;
    const alive=()=>workspaceAlive()&&root.isConnected&&root.firstElementChild===section;
    button.onclick=async()=>{
      if(busy||!alive())return;
      pending ||= {feature:'booking',purpose:'admin',expectedVersion:tenant.version,requestId:crypto.randomUUID()};
      busy=true;button.disabled=true;status.textContent='正在傳送測試通知給目前登入的管理員…';
      try{
        await send('platform.notification-recipient.test',pending);
        if(!alive())return;
        pending=null;status.textContent='LINE 已接受測試通知；請確認綁定的 LINE 收件者已收到。';
      }catch(error){
        if(!alive())return;
        if(!error.uncertain)pending=null;
        status.textContent=error.uncertain
          ?'無法確認測試是否送達；可使用相同操作識別碼重試，避免重複發送。'
          :error.message||'通知測試失敗。';
      }finally{busy=false;if(alive()){button.disabled=false;button.textContent=pending?'重試相同測試':'傳送測試給我';}}
    };
    // This separately verifies the recipient's identity. It never edits the
    // root-owned admin Login Channel or Messaging API credentials.
    window.MerchantNotificationRecipients?.mount?.({root:section,tenant,request:send});
  }
  let centralMerchantSlug='',centralMerchantEpoch=0,centralMerchantTenant=null;
  function resetCentralMerchant(message='') {
    centralMerchantEpoch++;
    centralMerchantSlug='';centralMerchantTenant=null;
    window.BusinessLineSettings?.clear();
    if(el('merchantCentralLineMount'))el('merchantCentralLineMount').hidden=true;
    el('merchantCentralSharedLineSettings')?.replaceChildren();
    if(el('merchantUnifiedLineStatus'))el('merchantUnifiedLineStatus').textContent=message;
    if(el('merchantSharedBusinessSelect'))el('merchantSharedBusinessSelect').value='';
  }
  // Merchant configuration precedes operational readiness. The backend still
  // authorizes each selected business and rejects suspended/expired tenants.
  const configurableMerchant = application=>application?.status==='approved'
    && application.tenant?.status==='active' && !application.tenant.expired;
  function renderCentralMerchantOptions(){
    const select=el('merchantSharedBusinessSelect');
    if(!select || !isAccount())return;
    const active=state.ownerApplications.filter(configurableMerchant);
    select.replaceChildren(new Option('請先選擇商家',''),...active.map(item=>new Option(item.businessName+' · '+item.slug,item.slug)));
    const available=active.some(item=>item.slug===centralMerchantSlug);
    if(centralMerchantSlug && !available) resetCentralMerchant('所選商家的管理權限已變更，已關閉設定；請重新選擇已核准的商家。');
    select.value=available?centralMerchantSlug:'';
    select.disabled=!active.length;
    if(!active.length && el('merchantUnifiedLineStatus')) el('merchantUnifiedLineStatus').textContent='目前沒有可設定的商家；請先確認商家已核准且未停用。';
  }
  async function selectCentralMerchant(slug,{focus=false}={}) {
    if(!isAccount()||state.qualification?.status!=='approved')return;
    const option=slug ? state.ownerApplications.find(item=>item.slug===slug && configurableMerchant(item)) : null;
    if(slug && !option){resetCentralMerchant('此商家目前沒有設定權限，請重新選擇。');return;}
    if(centralMerchantSlug===slug && centralMerchantTenant){
      if(focus)el('merchantUnifiedLineSettings')?.scrollIntoView?.({block:'start',behavior:'smooth'});
      return;
    }
    if(centralMerchantSlug && window.BusinessLineSettings?.hasUnsaved?.()
      && !window.confirm('目前商家有尚未儲存的 LINE 設定。確定放棄草稿並切換商家？')){
      if(el('merchantSharedBusinessSelect'))el('merchantSharedBusinessSelect').value=centralMerchantSlug;
      return;
    }
    if(!slug){
      resetCentralMerchant('已取消選擇商家；未儲存的草稿不會寫入任何商家。');
      try{const url=new URL(location.href);url.searchParams.delete('merchant');url.searchParams.delete('settings');history.replaceState(history.state,'',url.href);}catch{}
      return;
    }
    resetCentralMerchant();
    const epoch=centralMerchantEpoch,select=el('merchantSharedBusinessSelect');
    centralMerchantSlug=slug;select.value=slug;
    el('merchantUnifiedLineStatus').textContent='正在載入「'+option.businessName+'」的設定…';
    if(focus)el('merchantUnifiedLineSettings')?.scrollIntoView?.({block:'start',behavior:'smooth'});
    try {
      const result=await request('platform.application.bootstrap',{business:slug});
      if(!workspaceAlive()||epoch!==centralMerchantEpoch || centralMerchantSlug!==slug)return;
      const tenant=result.tenant;
      if(!tenant||tenant.slug!==slug||result.application?.status!=='approved'||tenant.status!=='active'||tenant.expired)
        throw Object.assign(Error('無法驗證此商家的設定權限。'),{code:'BUSINESS_FORBIDDEN'});
      centralMerchantTenant=tenant;
      const lineRoot=el('merchantCentralLineMount'),sharedRoot=el('merchantCentralSharedLineSettings');
      if(!lineRoot || !sharedRoot || !window.BusinessLineSettings?.mount)throw Error('會員端 LINE 設定元件尚未載入，請重新整理。');
      window.BusinessLineSettings.mount({root:lineRoot,sharedRoot,data:{tenant},
        request:(action,payload)=>request(action,{...payload,business:slug}),
        onUpdate:updated=>{
          if(!workspaceAlive()||epoch!==centralMerchantEpoch||centralMerchantSlug!==slug)return;
          centralMerchantTenant=updated;
          state.ownerApplications=state.ownerApplications.map(item=>item.slug===slug
            ? {...item,tenant:{...item.tenant,...updated}}:item);
        }});
      lineRoot.hidden=tenant.settingsPermissions?.memberLineSettings===false;
      el('merchantUnifiedLineStatus').textContent='目前編輯：'+option.businessName+'（'+slug+'）。會員端 LINE 設定僅套用於這間商家。';
      try {const url=new URL(location.href);url.searchParams.set('settings','shared');url.searchParams.set('merchant',slug);history.replaceState(history.state,'',url.href);}catch{}
    } catch(error) {
      if(!workspaceAlive()||epoch!==centralMerchantEpoch)return;
      resetCentralMerchant('無法載入商家設定：'+error.message);
    }
  }
  el('merchantSharedBusinessSelect')?.addEventListener('change',event=>void selectCentralMerchant(event.target.value));
  function clearAccount(){
    resetCentralMerchant();
    state.ownerApplications=[];merchantApplicationPending=null;merchantApplicationTarget=null;qualificationPending=null;
    if(el('myMerchantsWorkspace'))el('myMerchantsWorkspace').hidden=true;
    if(el('qualificationWorkspace'))el('qualificationWorkspace').hidden=true;
    el('myMerchantList')?.replaceChildren();el('pendingMerchantList')?.replaceChildren();
    el('merchantApplicationForm')?.reset();if(el('merchantApplicationDialog')?.open)el('merchantApplicationDialog').close();
    for(const id of ['merchantApplicationStatus','merchantApplicationMessage','qualificationReason','qualificationMessage'])if(el(id))el(id).textContent='';
  }
  const qualificationLabels={pending:'管理員資格等待總管理員審核',approved:'管理員資格已通過',rejected:'管理員資格未通過，可補充資料後重新申請',suspended:'管理員資格已停用，請聯絡總管理員'};
  function renderQualification(qualification){
    state.qualification=qualification;
    el('qualificationWorkspace').hidden=false;
    el('qualificationStatus').textContent=qualificationLabels[qualification?.status]||'尚未申請管理員資格';
    el('qualificationReason').textContent=qualification?.reviewReason?'審核理由：'+qualification.reviewReason:'';
    const button=el('submitQualification');button.hidden=Boolean(qualification&&!['rejected'].includes(qualification.status));
    button.disabled=qualificationBusy;button.textContent=qualificationPending?'重試相同資格申請':qualification?.status==='rejected'?'重新申請管理員資格':'申請管理員資格';
    if(qualification?.status!=='approved'){
      state.ownerApplications=[];merchantApplicationPending=null;merchantApplicationTarget=null;
      resetCentralMerchant();el('myMerchantsWorkspace').hidden=true;el('myMerchantList').replaceChildren();el('pendingMerchantList').replaceChildren();
      el('merchantApplicationForm').reset();if(el('merchantApplicationDialog').open)el('merchantApplicationDialog').close();
      if(qualification?.status==='pending')qualificationPending=null;
    }
  }
  async function refreshAccount(){
    if(refreshBusy||qualificationBusy||merchantApplicationBusy)return;
    refreshBusy=true;
    try{
      const {qualification}=await request('platform.qualification.bootstrap');
      if(!workspaceAlive())return false;
      renderQualification(qualification);
      if(qualification?.status==='approved'){
        const data=await request('platform.merchant.list');
        if(!workspaceAlive())return false;
        state.ownerApplications=data.applications||[];renderMyMerchants();
      }
      return true;
    }catch(error){if(workspaceAlive())el('platformStatus').textContent=error.message;return false;}
    finally{refreshBusy=false;}
  }
  function renderMyMerchants(){
    el('myMerchantsWorkspace').hidden=false;
    const list=el('myMerchantList'),pendingList=el('pendingMerchantList');
    list.replaceChildren();pendingList.replaceChildren();
    const otherApplications=state.ownerApplications.filter(item=>item.status!=='pending');
    const pendingApplications=state.ownerApplications.filter(item=>item.status==='pending');
    if(!otherApplications.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='尚無已核准或待修正的商家。';list.append(empty);}
    if(!pendingApplications.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='目前沒有審核中的商家。';pendingList.append(empty);}
    for(const application of [...pendingApplications,...otherApplications]){
      const card=document.createElement('article');card.className='tenant-card';card.dataset.applicationId=application.id;
      const title=document.createElement('h3');title.textContent=application.businessName;
      const info=document.createElement('p');info.textContent=application.slug;
      const badge=document.createElement('span');badge.className='badge';
      const tenant=application.tenant;
      const ready=application.status==='approved'&&tenant?.status==='active'&&!tenant.expired&&tenant.onboarding?.adminReady===true;
      badge.textContent=application.status==='pending'?'等待商家審核':application.status==='rejected'?'商家申請未通過':tenant?.status==='suspended'?'商家已停用':tenant?.expired?'商家使用期限已到':ready?'已核准・可管理':'已核准・等待開通';
      card.append(badge,title,info);
      if(application.status==='approved'&&tenant){
        const expiryInfo=document.createElement('div');expiryInfo.className='tenant-expiry-summary';
        expiryInfo.setAttribute('aria-label','商家使用期限');
        renderExpirySummary(expiryInfo,tenant);card.append(expiryInfo);
      }
      if(application.reviewReason){const reason=document.createElement('p');reason.textContent='審核理由：'+application.reviewReason;card.append(reason);}
      const actions=document.createElement('footer');
      if(ready){
        const manage=document.createElement('a');manage.href='/admin/?business='+encodeURIComponent(application.slug);manage.textContent='管理商家';manage.dataset.manageMerchant='true';manage.className='tenant-action-primary';
        actions.append(manage);
        // Root configures each merchant's Login and notification Channel. The
        // merchant's account shortcut only binds/tests that actor's recipient.
        if(tenant?.features?.booking===true && tenant?.features?.frontdesk===true){
          const frontdesk=document.createElement('a');frontdesk.href='/admin/frontdesk-settings/?business='+encodeURIComponent(application.slug);frontdesk.textContent='櫃檯設定';frontdesk.dataset.frontdeskSettingsEntry='true';frontdesk.className='tenant-action-secondary';
          actions.append(frontdesk);
        }
      }else{
        const unavailable=document.createElement('p');unavailable.textContent=application.status==='pending'?'審核通過並開通後，即可管理此商家。':application.status==='rejected'?'請依審核理由修正此申請。'
          : configurableMerchant(application)?'管理功能尚未開放；請等待總管理員設定登入與管理員通知。':'請聯絡總管理員確認開通、停用或使用期限。';
        actions.append(unavailable);
      }
      if(configurableMerchant(application)){
        const common=document.createElement('button');
        common.type='button';common.textContent='設定會員端 LINE／綁定管理員通知';common.dataset.merchantSharedSettings='true';common.className='tenant-action-secondary';
        common.addEventListener('click',()=>void selectCentralMerchant(application.slug,{focus:true}));
        actions.append(common);
      }
      if(application.status==='rejected'){
        const retry=document.createElement('button');retry.type='button';retry.className='secondary';retry.dataset.resubmitMerchant='true';retry.textContent='修正並重新申請';retry.disabled=Boolean(merchantApplicationPending)||merchantApplicationBusy;
        retry.addEventListener('click',()=>openMerchantApplication(application));actions.append(retry);
      }
      card.append(actions);(application.status==='pending'?pendingList:list).append(card);
    }
    el('newMerchantApplication').disabled=Boolean(merchantApplicationPending)||merchantApplicationBusy;
    renderCentralMerchantOptions();
    if(!centralMerchantSlug){
      const requested=new URLSearchParams(location.search);
      const merchant=['shared','notice'].includes(requested.get('settings')) ? requested.get('merchant') : '';
      if(merchant && state.ownerApplications.some(item=>item.slug===merchant && configurableMerchant(item))) void selectCentralMerchant(merchant);
    }
  }
  function lockMerchantApplication(locked){
    for(const node of el('merchantApplicationForm').querySelectorAll('input,button'))node.disabled=locked;
    el('newMerchantApplication').disabled=locked;
    for(const node of document.querySelectorAll('[data-resubmit-merchant]'))node.disabled=locked;
  }
  function resetMerchantApplication(application=null){
    if(merchantApplicationPending||merchantApplicationBusy)return;
    merchantApplicationTarget=application;const form=el('merchantApplicationForm');form.reset();lockMerchantApplication(false);
    form.elements.namedItem('businessName').value=application?.businessName||'';
    el('merchantApplicationTitle').textContent=application?'修正商家申請：'+application.businessName:'新增商家申請';
    el('merchantApplicationMessage').textContent='';
    el('submitMerchantApplication').textContent=application?'重新提交此商家':'提交商家申請';
  }
  const merchantApplicationDialog=el('merchantApplicationDialog');
  function openMerchantApplication(application=null){
    if(!isAccount()||state.qualification?.status!=='approved'||merchantApplicationBusy||merchantApplicationPending)return;
    resetMerchantApplication(application);
    merchantApplicationDialog.showModal();
    el('merchantApplicationForm').elements.namedItem('businessName').focus();
  }
  function closeMerchantApplication(){
    if(merchantApplicationBusy||merchantApplicationPending)return;
    merchantApplicationDialog.close();resetMerchantApplication();
  }
  merchantApplicationDialog?.addEventListener('cancel',event=>{
    if(merchantApplicationBusy||merchantApplicationPending)event.preventDefault();
    else resetMerchantApplication();
  });
  el('submitQualification')?.addEventListener('click',async()=>{
    if(!isAccount()||qualificationBusy||state.qualification&&state.qualification.status!=='rejected')return;
    if(!qualificationPending)qualificationPending={requestId:crypto.randomUUID()};
    qualificationBusy=true;el('submitQualification').disabled=true;el('qualificationMessage').textContent='正在提交管理員資格申請…';
    try{
      const data=await request('platform.qualification.submit',qualificationPending);qualificationPending=null;
      renderQualification(data.qualification);el('qualificationMessage').textContent='資格申請已送出。';
    }catch(error){
      if(!error.uncertain)qualificationPending=null;
      if(error.status===409){qualificationPending=null;qualificationBusy=false;await refreshAccount();}
      el('qualificationMessage').textContent=error.message;
    }finally{qualificationBusy=false;el('submitQualification').disabled=false;el('submitQualification').textContent=qualificationPending?'重試相同資格申請':'申請管理員資格';}
  });
  el('newMerchantApplication')?.addEventListener('click',()=>openMerchantApplication());
  el('closeMerchantApplication')?.addEventListener('click',closeMerchantApplication);
  el('merchantApplicationForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!isAccount()||state.qualification?.status!=='approved'||merchantApplicationBusy||!merchantApplicationDialog.open)return;
    const form=el('merchantApplicationForm');
    if(!merchantApplicationPending){
      if(!form.reportValidity())return;
      merchantApplicationPending={businessName:form.elements.namedItem('businessName').value.trim(),requestId:crypto.randomUUID(),
        ...(merchantApplicationTarget?{applicationId:merchantApplicationTarget.id,expectedVersion:merchantApplicationTarget.version}:{})};
    }
    merchantApplicationBusy=true;lockMerchantApplication(true);el('merchantApplicationMessage').textContent='正在提交商家申請…';
    try{
      const data=await request('platform.merchant.submit',merchantApplicationPending);
      state.ownerApplications=[...state.ownerApplications.filter(item=>item.id!==data.application.id),data.application];
      merchantApplicationPending=null;merchantApplicationTarget=null;merchantApplicationBusy=false;
      merchantApplicationDialog.close();resetMerchantApplication();renderMyMerchants();
      el('merchantApplicationStatus').textContent='商家申請已送出，既有商家維持原狀。';
    }catch(error){
      if(!error.uncertain)merchantApplicationPending=null;
      if(error.status===409){
        merchantApplicationTarget=null;merchantApplicationBusy=false;await refreshAccount();
        merchantApplicationDialog.close();
        el('merchantApplicationStatus').textContent='商家資料已更新，請重新開啟申請視窗確認。'+error.message;
      }else el('merchantApplicationMessage').textContent=error.message;
    }finally{
      merchantApplicationBusy=false;lockMerchantApplication(Boolean(merchantApplicationPending));
      el('submitMerchantApplication').disabled=false;
      el('submitMerchantApplication').textContent=merchantApplicationPending?'重試相同商家申請':merchantApplicationTarget?'重新提交此商家':'提交商家申請';
    }
  });
  function reviewButton(kind,item,decision,label){
    const button=document.createElement('button');button.type='button';button.className=decision==='approved'?'':'secondary';button.dataset.reviewDecision=decision;button.textContent=label;
    button.addEventListener('click',()=>openV2Review(kind,item,decision));return button;
  }
  function renderQualifications(){
    el('qualificationReviews').hidden=false;const list=el('qualificationList');list.replaceChildren();
    if(!state.qualifications.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='目前沒有管理員資格申請。';list.append(empty);}
    for(const qualification of state.qualifications){
      const card=document.createElement('article');card.className='tenant-card';card.dataset.qualificationId=qualification.id;
      const title=document.createElement('h3');title.textContent=qualification.displayName||qualification.applicantLineUserId||'LINE 管理員';
      const status=document.createElement('p');status.textContent=qualificationLabels[qualification.status]||qualification.status;
      const reason=document.createElement('p');reason.textContent=qualification.reviewReason?'審核理由：'+qualification.reviewReason:'';
      const actions=document.createElement('footer');
      if(['pending','suspended'].includes(qualification.status))actions.append(reviewButton('qualification',qualification,'approved',qualification.status==='suspended'?'恢復管理員資格':'核准資格'));
      if(qualification.status==='pending')actions.append(reviewButton('qualification',qualification,'rejected','拒絕資格'));
      if(qualification.status==='approved')actions.append(reviewButton('qualification',qualification,'suspended','停用資格'));
      card.append(title,status,reason,actions);list.append(card);
    }
  }
  function renderMerchantReviews(){
    const list=el('applicationList');list.replaceChildren();
    if(!state.applications.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='目前沒有商家申請。';list.append(empty);}
    for(const application of state.applications){
      const card=document.createElement('article');card.className='tenant-card';card.dataset.applicationId=application.id;
      const title=document.createElement('h3');title.textContent=application.businessName;
      const info=document.createElement('p');info.textContent=application.slug+' · '+({pending:'等待商家審核',approved:'已核准',rejected:'未通過'}[application.status]||application.status)+' · 管理員：'+adminDisplayName(application.applicantLineUserId)+' · LINE User ID：'+(application.applicantLineUserId||'資料待確認');
      const reason=document.createElement('p');reason.textContent=application.reviewReason?'審核理由：'+application.reviewReason:'';
      const actions=document.createElement('footer');
      if(application.status==='pending')actions.append(reviewButton('merchant',application,'approved','核准商家與功能'),reviewButton('merchant',application,'rejected','拒絕商家申請'));
      card.append(title,info,reason,actions);list.append(card);
    }
  }
  function lockV2Review(locked){
    for(const node of el('v2ReviewForm').querySelectorAll('input,textarea,button'))node.disabled=locked;
  }
  function openV2Review(kind,item,decision){
    if(reviewBusy||reviewPending)return;
    reviewSelection={kind,item,decision};const approvesMerchant=kind==='merchant'&&decision==='approved';
    el('v2ReviewTitle').textContent=(kind==='qualification'?'管理員資格':'商家申請')+'審核';
    el('v2ReviewDescription').textContent=(item.businessName||item.displayName||item.applicantLineUserId||'LINE 管理員')+' · '+({approved:'核准',rejected:'拒絕',suspended:'停用'}[decision]);
    el('v2ReviewGrants').hidden=!approvesMerchant;const list=el('v2ReviewFeatures');list.replaceChildren();
    if(approvesMerchant)for(const key of visibleFeatureKeys){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.dataset.v2Feature=key;label.append(input,document.createTextNode(permissionLabel(key,state.features[key])));list.append(label);}
    el('reviewReason').value='';el('reviewReason').required=decision!=='approved';el('v2ReviewMessage').textContent='';el('confirmV2Review').textContent='確認審核';lockV2Review(false);el('v2ReviewDialog').showModal();
    (decision==='approved'?el('confirmV2Review'):el('reviewReason')).focus();
  }
  el('v2ReviewForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!isV2()||!reviewSelection||reviewBusy)return;
    if(!reviewPending){
      if(!el('v2ReviewForm').reportValidity())return;
      const {kind,item,decision}=reviewSelection;const reason=el('reviewReason').value.trim();
      if(Array.from(reason).length>500){el('v2ReviewMessage').textContent='審核理由最多 500 個字。';return;}
      reviewPending={...(kind==='qualification'?{qualificationId:item.id}:{applicationId:item.id}),expectedVersion:item.version,decision,reason,requestId:crypto.randomUUID(),
        ...(kind==='merchant'&&decision==='approved'?{features:Object.fromEntries(featureKeys.map(key=>[key,visibleFeatureKeys.includes(key) && el('v2ReviewFeatures').querySelector('[data-v2-feature="'+key+'"]').checked]))}:{})};
    }
    reviewBusy=true;lockV2Review(true);el('v2ReviewMessage').textContent='正在儲存審核結果…';
    try{
      const kind=reviewSelection.kind;const data=await request('platform.'+kind+'.review',reviewPending);
      if(kind==='qualification'){state.qualifications=state.qualifications.map(item=>item.id===data.qualification.id?data.qualification:item);renderQualifications();}
      else{state.applications=state.applications.map(item=>item.id===data.application.id?data.application:item);await refresh();}
      reviewPending=null;reviewSelection=null;el('v2ReviewDialog').close();el('platformStatus').textContent='審核結果已更新。';
    }catch(error){
      if(!error.uncertain)reviewPending=null;
      if(error.status===409){reviewSelection=null;el('v2ReviewDialog').close();await refresh();el('platformStatus').textContent='資料版本已更新，已重新載入。請確認最新資料後再次審核。';}
      else el('v2ReviewMessage').textContent=error.message;
    }finally{
      reviewBusy=false;lockV2Review(Boolean(reviewPending));el('confirmV2Review').disabled=false;el('confirmV2Review').textContent=reviewPending?'重試相同審核操作':'確認審核';
    }
  });
  el('closeV2Review')?.addEventListener('click',()=>{if(!reviewBusy&&!reviewPending){reviewSelection=null;el('v2ReviewDialog').close();}});
  el('v2ReviewDialog')?.addEventListener('cancel',event=>{if(reviewBusy||reviewPending)event.preventDefault();else reviewSelection=null;});

  function rootDialogOpen(){
    return ['v2ReviewDialog','approvalDialog','tenantDialog','grantDialog','expiryDialog','rootLineDialog','merchantOperatorReview','merchantRemovalDialog'].some(id=>el(id)?.open);
  }
  async function refresh({background=false}={}) {
    // Foreground refreshes outrank polls started before an approval or explicit reload.
    // A successful root mutation also increments this revision in request().
    const revision=background?rootRevision:++rootRevision;
    // Fetch both lists before committing either: never display a half-updated review snapshot.
    const results=await Promise.allSettled([
      request('platform.bootstrap'),
      isV2()?request('platform.qualification.list'):Promise.resolve({qualifications:[]})
    ]);
    // Keep the batch pending after an early failure until its sibling settles.
    const failed=results.find(result=>result.status==='rejected');
    if(failed)throw failed.reason;
    const [data,qualificationData]=results.map(result=>result.value);
    const qualifications=qualificationData.qualifications||[];
    if(revision!==rootRevision||!state.idToken)return null;
    if(background&&(state.busy||reviewBusy||reviewPending||document.hidden||rootDialogOpen()))return null;
    rootCanEnterMerchant=data.canManageSharedFrontdesk===true;
    const snapshot=JSON.stringify([data.tenants||[],data.applications||[],data.features||{},qualifications,rootCanEnterMerchant]);
    const changed=snapshot!==rootSnapshot;
    // Preserve existing list nodes and focus when a manual or scheduled read is unchanged.
    if(changed){
      state.tenants=data.tenants||[];state.applications=data.applications||[];
      state.features=data.features;
      if(isV2()){state.qualifications=qualifications;renderQualifications();el('applicationListTitle').textContent='商家申請審核';}
      render();renderApplications();
    }
    rootSnapshot=snapshot;
    syncSharedFrontdeskCapability(data.canManageSharedFrontdesk,data.profile?.displayName);
    return {...data,changed};
  }
  function rootCanRefresh(){
    return !merchantEntry&&Boolean(state.idToken)&&!el('platformWorkspace').hidden&&!document.hidden
      &&navigator.onLine!==false&&!state.busy&&!reviewBusy&&!reviewPending&&!rootDialogOpen();
  }
  async function refreshRoot({manual=false}={}){
    if(!rootCanRefresh())return;
    const button=el('rootSyncNow'),status=el('rootSyncStatus');
    if(rootRefreshBusy){
      // A manual click during a poll must not disappear. Run one fresh read afterward.
      if(manual){
        rootManualQueued=true;
        if(button)button.disabled=true;
        if(status)status.textContent='正在同步待審申請…';
      }
      return;
    }
    rootRefreshBusy=true;
    // Only an explicit click affects the button. Automatic five-second checks stay invisible.
    if(manual){
      if(button)button.disabled=true;
      if(status)status.textContent='正在同步待審申請…';
    }
    try{
      const data=await refresh({background:!manual});
      if(data&&status&&!rootManualQueued){
        const message=data.changed?'已同步最新管理員資格與商家申請。':'審核清單已是最新資料。';
        if(status.textContent!==message)status.textContent=message;
      }
    }catch(error){
      if(state.idToken&&status&&!rootManualQueued)status.textContent='同步失敗：'+error.message+'；將自動再試。';
    }finally{
      rootRefreshBusy=false;
      if(rootManualQueued){
        rootManualQueued=false;
        if(rootCanRefresh())void refreshRoot({manual:true});
        else if(button)button.disabled=false;
      }else if(manual&&button)button.disabled=false;
    }
  }
  el('rootSyncNow')?.addEventListener('click',()=>void refreshRoot({manual:true}));
  function collect() {return {name:fields.namedItem('name').value.trim(),slug:fields.namedItem('slug').value.trim(),ownerLineUserId:fields.namedItem('ownerLineUserId').value.trim(),
    features:Object.fromEntries(featureKeys.map(key=>[key,visibleFeatureKeys.includes(key) && Boolean(form.querySelector('[data-feature="'+key+'"]')?.checked)])),
    line:Object.fromEntries(lineKeys.map(key=>[key,fields.namedItem(key).value.trim()])),
    credentials:{channelAccessToken:fields.namedItem('channelAccessToken').value.trim(),channelSecret:fields.namedItem('channelSecret').value.trim()}};}
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(state.busy)return;
    if(!state.pending&&!form.reportValidity())return;
    if(!state.pending)state.pending={requestId:crypto.randomUUID(),tenantId:state.current?.id || crypto.randomUUID(),expectedVersion:state.current?.version || 0,tenant:collect()};
    lock(true);message('正在安全儲存…');
    try {const result=await request('platform.tenant.save',state.pending);state.tenants=[result.tenant,...state.tenants.filter(item=>item.id!==result.tenant.id)];render();state.pending=null;resetSecrets();dialog.close();lock(false);el('platformStatus').textContent='商家設定已儲存。獨立資料環境驗證完成前維持待佈建。';}
    catch(error){
      message(error.message);
      if(error.uncertain&&state.pending){state.busy=false;el('saveTenant').disabled=false;el('saveTenant').textContent='重試相同儲存操作';}
      else {state.pending=null;lock(false);el('saveTenant').textContent='儲存商家設定';}
    }
  });
  el('closeTenant').addEventListener('click',()=>{if(!state.pending&&!state.busy){resetSecrets();dialog.close();}});
  dialog.addEventListener('cancel',event=>{if(state.pending||state.busy)event.preventDefault();else resetSecrets();});
  dialog.addEventListener('close',()=>{if(!state.pending)resetSecrets();});
  form.addEventListener('change',featureRequirements);
  el('newTenant').addEventListener('click',()=>fill());

  // Root feature-only editor: no merchant LINE fields or secrets are read.
  const grantDialog=el('grantDialog'),grantForm=el('grantForm');
  let grantPending=null,grantTenant=null;
  const defaultEntitlements={
    membershipTiers:['general','silver','gold','platinum'],membershipTierEnabled:true,
    pointCardLimit:null,pointLotteryEnabled:true,eventTicketLimit:null,
    monthlyActivityLimit:null,technicianLimit:null,
  };
  function loadGrantEntitlements(tenant) {
    const settings=tenant?.entitlements||defaultEntitlements;
    grantForm.querySelector('[data-grant-tier-enabled]').checked=settings.membershipTierEnabled!==false;
    for(const input of grantForm.querySelectorAll('[data-grant-limit]')) {
      const value=settings[input.dataset.grantLimit];
      input.value=value===null||value===undefined?'':String(value);
    }
    grantForm.querySelector('[data-grant-lottery]').checked=settings.pointLotteryEnabled===true;
    const disabledTicketTypes=settings.disabledEventTicketTypes??[];
    for(const input of grantForm.querySelectorAll('[data-grant-event-ticket-type]'))
      input.checked=!disabledTicketTypes.includes(input.dataset.grantEventTicketType);
  }
  function readGrantEntitlements() {
    const entitlements={membershipTiers:[...defaultEntitlements.membershipTiers],
      membershipTierEnabled:grantForm.querySelector('[data-grant-tier-enabled]').checked,
      pointLotteryEnabled:grantForm.querySelector('[data-grant-lottery]').checked,
      disabledEventTicketTypes:Array.from(grantForm.querySelectorAll('[data-grant-event-ticket-type]'))
        .filter(input=>!input.checked).map(input=>input.dataset.grantEventTicketType)};
    for(const input of grantForm.querySelectorAll('[data-grant-limit]'))
      entitlements[input.dataset.grantLimit]=input.value.trim()===''?null:Number(input.value);
    return entitlements;
  }
  function openGrantDialog(tenant) {
    grantTenant=tenant;grantPending=null;
    el('grantDescription').textContent=tenant.name+' · '+tenant.slug;
    const list=el('grantFeatures');list.replaceChildren();
    for(const [key,label] of visibleFeatureEntries(state.features)) {
      const wrap=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.dataset.grantFeature=key;input.checked=key==='technician'
        ? (tenant.features?.technician ?? (tenant.features?.booking===true))
        : tenant.features?.[key]===true;
      wrap.append(input,document.createTextNode(permissionLabel(key,label)));list.append(wrap);
    }
    loadGrantEntitlements(tenant);
    syncGrantDetailAvailability();
    el('grantMessage').textContent='';el('saveGrant').disabled=false;
    grantDialog.showModal();
  }
  function syncGrantDetailAvailability() {
    for(const section of grantForm.querySelectorAll('[data-entitlement-feature]')) {
      const feature=section.dataset.entitlementFeature;
      const available=grantForm.querySelector('[data-grant-feature="'+feature+'"]')?.checked===true;
      section.setAttribute('aria-disabled',available?'false':'true');
      for(const field of section.querySelectorAll('input'))field.disabled=!available;
    }
  }
  grantForm.addEventListener('change',()=>{grantPending=null;syncGrantDetailAvailability();});
  grantForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!grantTenant)return;
    if(!grantPending){
      const proposed=readGrantEntitlements();
      const baseline=grantTenant.entitlements||defaultEntitlements;
      const entitlementsChanged=Object.keys(proposed).some(key=>
        Array.isArray(proposed[key])?JSON.stringify(proposed[key])!==JSON.stringify(key==='disabledEventTicketTypes'?(baseline[key]??[]):baseline[key]):proposed[key]!==baseline[key]);
      grantPending={
        tenantId:grantTenant.id,expectedVersion:grantTenant.version,requestId:crypto.randomUUID(),
        features:Object.fromEntries(featureKeys.map(key=>[key,visibleFeatureKeys.includes(key) && Boolean(grantForm.querySelector('[data-grant-feature="'+key+'"]')?.checked)])),
        ...(entitlementsChanged?{entitlements:proposed}:{}),
      };
    }
    el('saveGrant').disabled=true;el('grantMessage').textContent='正在儲存授權…';
    try{
      const result=await request('platform.tenant.features.save',grantPending);
      state.tenants=state.tenants.map(x=>x.id===result.tenant.id?result.tenant:x);
      grantDialog.close();grantPending=null;grantTenant=null;render();
      el('platformStatus').textContent='功能授權已更新。商家 LINE 設定仍由管理員自行維護。';
    }catch(error){
      el('grantMessage').textContent=error.message;
      if(!error.uncertain)grantPending=null;
    }finally{el('saveGrant').disabled=false;}
  });
  el('closeGrant').addEventListener('click',()=>{if(!el('saveGrant').disabled){grantPending=null;grantTenant=null;grantDialog.close();}});
  grantDialog.addEventListener('cancel',event=>{if(el('saveGrant').disabled)event.preventDefault();else{grantPending=null;grantTenant=null;}});
  // Applications are independent from the legacy admin membership table.
  const approvalDialog=el('approvalDialog'),approvalForm=el('approvalForm');
  function renderApplications() {
    if(isV2()){renderMerchantReviews();return;}
    const list=el('applicationList');list.replaceChildren();
    const pending=state.applications.filter(item=>item.status==='pending');
    if(!pending.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='目前沒有待審核的管理員。';list.append(empty);return;}
    for(const application of pending) {
      const card=document.createElement('article');card.className='tenant-card';
      const title=document.createElement('h3');title.textContent=application.businessName;
      const info=document.createElement('p');info.textContent=application.slug+' · 管理員：'+adminDisplayName(application.applicantLineUserId)+' · LINE User ID：'+(application.applicantLineUserId||'資料待確認')+' · 申請時間 '+new Date(application.requestedAt).toLocaleString('zh-TW');
      const approve=document.createElement('button');approve.type='button';approve.textContent='審核與選擇功能';
      approve.addEventListener('click',()=>{
        state.approval={applicationId:application.id,requestId:crypto.randomUUID(),features:null};
        el('approvalDescription').textContent=application.businessName+' ('+application.slug+')';
        const box=el('approvalFeatures');box.replaceChildren();
        for(const [key,label] of visibleFeatureEntries(state.features)) {
          const wrap=document.createElement('label'),input=document.createElement('input');
          input.type='checkbox';input.dataset.approveFeature=key;
          wrap.append(input,document.createTextNode(permissionLabel(key,label)));box.append(wrap);
        }
        el('approvalMessage').textContent='';el('confirmApproval').disabled=false;approvalDialog.showModal();
      });card.append(title,info,approve);list.append(card);
    }
  }
  approvalForm.addEventListener('change',()=>{if(state.approval)state.approval.features=null;});
  approvalForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!state.approval)return;
    if(!state.approval.features)state.approval.features=Object.fromEntries(
      featureKeys.map(key=>[key,visibleFeatureKeys.includes(key) && Boolean(approvalForm.querySelector('[data-approve-feature="'+key+'"]')?.checked)]));
    el('confirmApproval').disabled=true;el('approvalMessage').textContent='正在審核…';
    try{
      const result=await request('platform.application.approve',state.approval);
      state.tenants=[result.tenant,...state.tenants.filter(x=>x.id!==result.tenant.id)];
      state.applications=state.applications.map(x=>x.id===state.approval.applicationId?{...x,status:'approved'}:x);
      state.approval=null;approvalDialog.close();render();renderApplications();
      el('platformStatus').textContent='已審核通過；已核准的管理功能與用戶端已開放，一般管理員可在管理工作台各功能區塊設定 LINE。';
    }catch(error){
      el('approvalMessage').textContent=error.message;
      if(!error.uncertain)state.approval.features=null;
    }finally{el('confirmApproval').disabled=false;}
  });
  el('closeApproval').addEventListener('click',()=>{if(!el('confirmApproval').disabled){state.approval=null;approvalDialog.close();}});
  approvalDialog.addEventListener('cancel',e=>{if(el('confirmApproval').disabled)e.preventDefault();else state.approval=null;});

  const applicationForm=el('applicationForm'),merchantForm=el('merchantLineForm');
  const featureLiffNames={membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'};
  let merchantPanel='shared',merchantWorkspaceTab='overview',merchantDirty=false,merchantSaving=false,latestMine=null;
  let titleDirty=false,titleSaving=false,titlePending=null;
  const hasFeatureLine = tenant => merchantEntry && tenant?.moduleLine !== undefined;
  const lineLabels={adminChannelId:'管理端 Login Channel ID',memberChannelId:'會員端 Login Channel ID',messagingChannelId:'Messaging API Channel ID',adminLiffId:'管理端 LIFF ID',memberLiffId:'會員卡 LIFF ID',pointsLiffId:'集點卡 LIFF ID',eventLiffId:'活動票券 LIFF ID',calendarLiffId:'活動日曆 LIFF ID',bookingLiffId:'預約 LIFF ID',credentials:'Messaging API token 與 secret'};
  function installFieldHelp() {
    for(const key of [...lineKeys,'channelAccessToken','channelSecret']) {
      const input=merchantForm.elements.namedItem(key);if(!input)continue;
      const help=document.createElement('small');help.id='lineHelp-'+key;
      help.textContent=key.endsWith('LiffId')?'LINE Developers → 對應 LINE Login Channel → LIFF → LIFF ID。需先取得平台提供的商家專屬 Endpoint URL。'
        :key==='channelAccessToken'?'LINE Developers → Messaging API Channel → Messaging API → Channel access token (long-lived)。已有 token 請沿用；重新發行會讓原 token 失效。'
        :key==='channelSecret'?'LINE Developers → Messaging API Channel → Basic settings → Channel secret。'
        :'LINE Developers → '+(key==='messagingChannelId'?'Messaging API':'LINE Login')+' Channel → Basic settings → Channel ID。';
      input.setAttribute('aria-describedby',help.id);input.insertAdjacentElement('afterend',help);
    }
  }
  installFieldHelp();
  function renderJourney(application,tenant) {
    const journey=el('onboardingJourney');if(!journey)return;
    journey.hidden=false;
    const approved=application?.status==='approved'&&tenant?.status!=='suspended';
    const complete=approved&&tenant?.onboarding?.configurationComplete===true;
    const steps=['submitted','approved','configured','verified','live'];
    const current=!application||application.status==='rejected'?0:!approved?1:tenant?.onboarding?.adminReady?4:!complete?2:3;
    for(const [index,key] of steps.entries()) {
      const node=journey.querySelector('[data-journey="'+key+'"]');
      node.dataset.state=index<current?'done':index===current?'current':'waiting';
      if(index===current)node.setAttribute('aria-current','step');else node.removeAttribute('aria-current');
    }
    if(tenant?.status==='suspended')for(const node of journey.querySelectorAll('[aria-current]'))node.removeAttribute('aria-current');
  }
  function renderChecklist(tenant) {
    const list=el('merchantChecklist');if(!list)return;
    list.replaceChildren();let status=tenant.onboarding;
    if(hasFeatureLine(tenant)){
      const configured={};
      for(const [feature,key]of Object.entries(featureLiffNames))if(tenant.features?.[feature]){
        const line={...tenant.line,...tenant.moduleLine?.[feature]?.line},id=line[key];
        const ready=/^\d{5,30}-[A-Za-z0-9_-]+$/.test(id||'')&&id.startsWith(line.memberChannelId+'-');
        configured[feature]={configured:ready,missing:ready?[]:[key]};
      }
      const commonMissing=['adminChannelId','adminLiffId'].filter(key=>!tenant.line?.[key]);
      status={...tenant.onboarding,commonMissing,features:configured,configurationComplete:!commonMissing.length&&Object.values(configured).every(x=>x.configured)};
    }
    const row=(name,detail,panel)=>{
      const article=document.createElement('article'),body=document.createElement('div'),title=document.createElement('strong'),p=document.createElement('p');
      title.textContent=name;p.textContent=detail;body.append(title,p);article.append(body);
      if(panel){const button=document.createElement('button');button.type='button';button.className='secondary';button.dataset.setupFeature=panel;button.textContent='前往設定';button.addEventListener('click',()=>{if(panel==='frontdesk')location.assign('/admin/frontdesk-settings/?business='+encodeURIComponent(selectedBusiness||tenant.slug));else{selectMerchantPanel(panel);merchantForm.scrollIntoView?.({block:'start'});}});article.append(button);}
      list.append(article);
    };
    const missing=status?.commonMissing;
    row('商家管理端登入（由總管理員設定）',!status?'設定狀態尚未同步，請重新整理。':missing.length?'總管理員尚未完成管理端登入：'+missing.map(key=>lineLabels[key]||key).join('、')+'。一般管理員無須填寫。':'總管理員已設定管理端登入。請於「我的商家」綁定自己的通知 LINE。',null);
    for(const [key,label] of visibleFeatureEntries(state.features))if(tenant.features?.[key]===true) {
      if(key==='technician'){
        row(label,tenant.features.booking===true?'由總管理員開放。請到管理端「技師」審核、配對與管理班表。':'須先開通預約功能才能使用技師功能。',tenant.features.booking===true?'technician':null);
        continue;
      }
      if(key==='frontdesk'){
        row(label,tenant.features.booking===true?'請至獨立櫃檯設定頁面完成 LINE 入口、官方帳號與人員審核。':'須先由總管理員開通預約功能才能使用。',tenant.features.booking===true?'frontdesk':null);
        continue;
      }
      const feature=status?.features?.[key];
      row(label,status?.adminReady?'管理功能已開放。'+(feature?.missing.length?'自有 LINE 入口尚缺：'+feature.missing.map(name=>lineLabels[name]||name).join('、'):'可使用下方專屬入口。'):!feature?'等待伺服器確認設定。':feature.missing.length?'尚缺：'+feature.missing.map(name=>lineLabels[name]||name).join('、')
        :featureLiffNames[key]?'LIFF ID 已保存；用戶入口尚未開放。':'沿用共用 LINE 設定，無需額外 LIFF；功能尚未開放。',key);
    }
    const next=el('merchantNextAction');
    const firstMissing=Object.entries(status?.features||{}).find(([,item])=>!item.configured)?.[0];
    next.hidden=status?.configurationComplete===true||status?.grantedCount===0||Boolean(missing?.length);
    next.textContent='下一步：設定'+(state.features[firstMissing]||'會員端 LINE');
    next.onclick=()=>{selectMerchantPanel(firstMissing||'membership');merchantForm.scrollIntoView?.({block:'start'});};
    el('merchantLaunchStatus').dataset.ready=String(status?.adminReady===true);
    const launch=el('merchantLaunchStatus').querySelector('.onboarding-actions');
    for(const old of launch.querySelectorAll('[data-business-launch]'))old.remove();
    for(const button of launch.querySelectorAll('button[disabled]'))button.hidden=status?.adminReady===true;
    if(status?.adminReady){
      const surfaces={membership:'member',points:'points',events:'event',calendar:'calendar',booking:'booking'};
      const link=(label,path)=>{const a=document.createElement('a');a.className='primary';a.textContent=label;a.dataset.businessLaunch='true';a.href=path;launch.prepend(a);};
      link('進入已核准的管理功能','/admin/?business='+encodeURIComponent(tenant.slug));
      for(const [feature,path]of Object.entries(surfaces))if(tenant.features[feature])link('開啟'+state.features[feature]+'用戶端','/'+path+'/?business='+encodeURIComponent(tenant.slug));
      const endpoints=document.createElement('div');endpoints.dataset.businessLaunch='true';
      const heading=document.createElement('strong');heading.textContent='LINE LIFF Endpoint URL（可直接複製）';endpoints.append(heading);
      for(const [feature,path]of Object.entries(surfaces))if(tenant.features[feature]){const p=document.createElement('p');p.textContent=state.features[feature]+'：'+location.origin+'/'+path+'/?business='+tenant.slug;endpoints.append(p);}
      launch.append(endpoints);
    }
    el('merchantLaunchMessage').textContent=status?.adminReady?'核准即開通。請進入管理功能設定會員條款、卡片、票券及預約內容；已儲存的公開內容會提供給此商家的用戶。自有 LINE 入口與通知可在下方設定，不需再次等待平台開通。':!status?'尚無法取得開通檢查結果，請稍後重新檢查。'
      :status.grantedCount===0?'總管理員尚未開放功能，請先聯絡總管理員調整功能授權。'
      :status.configurationComplete?'LINE 設定已完整保存。下一步由平台完成商家專屬服務及實際 LINE 登入驗證。你目前無需重複儲存；用戶端尚未開放。'
      :'管理端登入與管理員通知由總管理員設定；請設定已核准會員功能的 LIFF ID，並在「我的商家」完成自己的通知 LINE 綁定與測試。';
  }
  function lockMerchant(value) {
    for(const node of merchantForm.querySelectorAll('input'))node.disabled=value;
    for(const node of document.querySelectorAll('#merchantFeatureNav button,#merchantChecklist button,#merchantNextAction,#reloadMerchantSettings'))node.disabled=value;
  }
  el('copySetupSummary')?.addEventListener('click',async()=>{
    const tenant=state.merchant;if(!tenant)return;
    const status=tenant.onboarding;
    const missing=[...(status?.commonMissing||[]),...Object.values(status?.features||{}).flatMap(item=>item.missing)];
    const summary='商家：'+tenant.name+'\n商家代碼：'+tenant.slug+'\nLINE 設定：'+(status?.configurationComplete?'必填資料已保存':status?'尚缺 '+missing.map(key=>lineLabels[key]||key).join('、'):'等待確認')
      +'\n核准功能：'+visibleFeatureEntries(state.features).filter(([key])=>tenant.features?.[key]===true).map(([key,label])=>permissionLabel(key,label)).join('、')
      +(status?.adminReady?'\n管理業務／用戶端：已開放\n管理入口：'+location.origin+'/admin/?business='+tenant.slug:'\n管理業務／用戶端：尚未開放\n請聯絡總管理員確認申請。');
    try{await navigator.clipboard.writeText(summary);el('copySetupMessage').textContent='開通狀態已複製，可貼給平台聯絡人；不含憑證。';}
    catch{el('copySetupMessage').textContent='無法自動複製，請將本頁顯示的商家代碼與開通狀態提供給平台聯絡人。';}
  });
  function selectMerchantWorkspaceTab(requested) {
    const tenant=state.merchant;
    const granted=Object.keys(featureLiffNames).some(key=>tenant?.features?.[key]===true);
    merchantWorkspaceTab=requested==='line'&&granted?'line':'overview';
    if(requested==='line' && typeof location!=='undefined' && typeof URLSearchParams!=='undefined' && new URLSearchParams(location.search).get('settings')==='shared'){
      const url=new URL(location.href);url.searchParams.delete('settings');
      history.replaceState(history.state,'',url.href);
    }
    const tabs=[
      {key:'overview',tab:el('merchantOverviewTab'),panel:el('merchantOverviewPanel'),allowed:true},
      {key:'line',tab:el('merchantLineSettingsTab'),panel:el('merchantLineSettingsPanel'),allowed:granted}
    ];
    if(tabs.some(item=>!item.tab||!item.panel))return;
    for(const item of tabs){
      item.tab.hidden=!item.allowed;
      item.tab.disabled=!item.allowed;
      const active=item.key===merchantWorkspaceTab;
      item.tab.setAttribute('aria-selected',String(active));
      item.tab.tabIndex=active?0:-1;
      item.panel.hidden=!active;
    }
  }
  function handleMerchantWorkspaceTabKeydown(event) {
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    const tabs=[
      ['overview',el('merchantOverviewTab')],
      ['line',el('merchantLineSettingsTab')]
    ].filter(([,tab])=>tab&&!tab.hidden&&!tab.disabled);
    if(tabs.length<2)return;
    event.preventDefault();
    const current=tabs.findIndex(([key])=>key===merchantWorkspaceTab);
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1
      :event.key==='ArrowRight'?(current+1)%tabs.length:(current+tabs.length-1)%tabs.length;
    selectMerchantWorkspaceTab(tabs[next][0]);
    tabs[next][1].focus();
  }
  for(const id of ['merchantOverviewTab','merchantLineSettingsTab']){
    el(id)?.addEventListener('click',()=>selectMerchantWorkspaceTab(id==='merchantOverviewTab'?'overview':'line'));
    el(id)?.addEventListener('keydown',handleMerchantWorkspaceTabKeydown);
  }
  function selectMerchantPanel(feature, reveal = true) {
    if(merchantSaving||state.merchantPending)return;
    const tenant=state.merchant;
    if(hasFeatureLine(tenant)){
      if(reveal)selectMerchantWorkspaceTab('line');
      window.BusinessLineSettings?.select(feature);return;
    }
    // A stale bookmark or a forged query string never exposes an unapproved feature.
    merchantPanel=feature==='shared'||(Object.keys(featureLiffNames).includes(feature)&&tenant?.features?.[feature]===true)?feature:'shared';
    if (reveal) selectMerchantWorkspaceTab('line');
    for(const panel of merchantForm.querySelectorAll('[data-merchant-panel]'))
      panel.hidden=panel.dataset.merchantPanel!==merchantPanel;
    for(const button of el('merchantFeatureNav').querySelectorAll('[data-line-feature]'))
      button.setAttribute('aria-current',button.dataset.lineFeature===merchantPanel?'page':'false');
    for(const name of ['adminChannelId','memberChannelId','messagingChannelId','adminLiffId'])
      merchantForm.elements.namedItem(name).required=merchantPanel==='shared';
    for(const [featureKey,name] of Object.entries(featureLiffNames))
      merchantForm.elements.namedItem(name).required=merchantPanel===featureKey;
    for(const name of ['channelAccessToken','channelSecret'])
      merchantForm.elements.namedItem(name).required=merchantPanel==='shared'&&!tenant?.credentialsConfigured;
    el('saveMerchantLine').disabled=merchantPanel==='integrations';
    el('merchantMessage').textContent='';
    try {
      const url=new URL(window.location.href);
      if(merchantPanel==='shared')url.searchParams.delete('feature');
      else url.searchParams.set('feature',merchantPanel);
      window.history.replaceState(window.history.state,'',url.href);
    } catch {}
  }
  function renderMerchantNav(tenant) {
    const simple=el('merchantSimpleLine'),modern=hasFeatureLine(tenant);
    if(tenant.settingsPermissions?.memberLineSettings===false){
      // The independently authorized recipient panel belongs to the merchant
      // workspace, not to its optional member LINE editor.
      window.BusinessLineSettings?.clear({preserveAdminNotice:true});
      if(simple){simple.hidden=true;delete simple.dataset.mounted;}
      el('merchantFeatureNav').hidden=true;merchantForm.hidden=true;return;
    }
    if(simple){simple.hidden=!modern;el('merchantFeatureNav').hidden=modern;merchantForm.hidden=modern;}
    if(modern){
      for(const input of merchantForm.querySelectorAll('input'))input.disabled=true;
      if(!simple||!window.BusinessLineSettings?.mount)throw Error('LINE 設定元件尚未載入，請重新整理後再試。');
      const requested=new URLSearchParams(location.search).get('feature');simple.dataset.mounted='true';
      window.BusinessLineSettings.mount({root:simple,centralizedSharedSettings:true,data:{tenant},
        request:(action,payload)=>request(action,{...payload,business:selectedBusiness||tenant.slug}),
        onUpdate:updated=>{state.merchant=updated;state.mineSignature=JSON.stringify(['approved',updated.version,updated.status,updated.expired,updated.settingsPermissions]);renderChecklist(updated);},
        onSelect:feature=>{try{const url=new URL(location.href);if(feature)url.searchParams.set('feature',feature);else url.searchParams.delete('feature');history.replaceState(history.state,'',url.href);}catch{}}
      });
      if(requested)window.BusinessLineSettings.select(requested);
      return;
    }
    const nav=el('merchantFeatureNav');nav.replaceChildren();
    // Fail closed: only server-returned grants are rendered on the top bar.
    // Productized business mutations remain unavailable until isolated APIs exist.
    for(const [feature,label] of [['shared','共用 LINE 設定'],...Object.entries(state.features).filter(([key])=>Object.keys(featureLiffNames).includes(key))]) {
      if(feature!=='shared'&&tenant.features?.[feature]!==true)continue;
      const button=document.createElement('button');
      button.type='button';button.dataset.lineFeature=feature;button.textContent=label;
      button.addEventListener('click',()=>selectMerchantPanel(feature));
      nav.append(button);
    }
    const requested=new URLSearchParams(window.location.search).get('feature');
    selectMerchantPanel(requested||merchantPanel, false);
  }
  function renderMine(data){
    state.mineSignature=JSON.stringify([data.application?.status,data.tenant?.version,data.tenant?.status,data.tenant?.expired,data.tenant?.settingsPermissions]);
    state.merchant=data.tenant||null;state.features=data.features||state.features;
    state.merchantPending=null;merchantDirty=false;latestMine=null;lockMerchant(false);
    titleDirty=false;titlePending=null;
    if(el('merchantTitleStatus'))el('merchantTitleStatus').textContent='';
    if(el('merchantSyncStatus'))el('merchantSyncStatus').textContent='';
    if(el('reloadMerchantSettings'))el('reloadMerchantSettings').hidden=true;
    const application=data.application;
    if(isV2()&&selectedBusiness&&application?.status==='approved'){
      renderAdminNoticeTest(el('merchantAdminNoticeTest'),data.tenant,
        (action,payload)=>request(action,{...payload,business:selectedBusiness}));
    }else{
      el('merchantAdminNoticeTest')?.replaceChildren();
      window.MerchantNotificationRecipients?.clear?.();
    }
    if(!data.tenant||(data.tenant.status==='suspended'||data.tenant.expired))for(const key of ['channelAccessToken','channelSecret'])merchantForm.elements.namedItem(key).value='';
    if(isV2()&&selectedBusiness){el('onboardingJourney').hidden=true;}else renderJourney(application,data.tenant);
    el('applicationWorkspace').hidden=isV2()&&Boolean(selectedBusiness);
    el('applicationForm').hidden=Boolean(application&&application.status!=='rejected');
    const progress=el('applicationProgress');
    progress.hidden=!application;
    progress.textContent=application?('申請商家：'+application.businessName+' · '+
      ({pending:'等待總管理員審核',approved:'審核通過',rejected:'申請未通過，可重新提交'}[application.status]||'狀態待確認')):'';
    el('merchantWorkspace').hidden=application?.status!=='approved'||!data.tenant||(data.tenant.status==='suspended'||data.tenant.expired);
    if((data.tenant?.status==='suspended'||data.tenant?.expired))progress.textContent=data.tenant?.expired?'使用期限已到，請聯絡總管理員。':'此管理員已停用，請聯絡總管理員。';
    if(el('applicationNextStep'))el('applicationNextStep').textContent=(data.tenant?.status==='suspended'||data.tenant?.expired)?'請聯絡總管理員確認停用原因。'
      :application?.status==='pending'?'下一步由總管理員審核並勾選開放功能。你現在不必填 LINE 資料；請保留此入口，審核結果會在本頁更新。申請時間：'+new Date(application.requestedAt).toLocaleString('zh-TW')
      :application?.status==='approved'?(data.tenant?.onboarding?.adminReady?'審核已通過，管理功能與專屬用戶端已開放。請進入管理功能儲存業務設定，並分享下方用戶連結。':'審核已通過。正在確認業務空間，請重新檢查進度。')
      :application?.status==='rejected'?'請確認商家資料後重新提交；如需了解原因，請聯絡總管理員。':'填寫商家資料並提交，由總管理員審核。';
    if(isV2()&&(!data.tenant||data.application?.status!=='approved'||data.tenant.status==='suspended'||data.tenant.expired)){clearPrivateMerchant();return;}
    if(!data.tenant)return;
    const tenant=data.tenant;
    const titleForm=el('merchantTitleForm');
    if(titleForm){titleForm.elements.namedItem('title').value=tenant.siteTitle||'';
      if(el('merchantTitlePreview'))el('merchantTitlePreview').textContent=(tenant.siteTitle||tenant.name)+'｜預約';
      titleForm.hidden=!isV2()||tenant.settingsPermissions?.clientPageTitle===false;}
    if(!isV2()&&tenant.onboarding?.adminReady&&['/admin/','/admin/workspace.html'].includes(location.pathname)&&!new URLSearchParams(location.search).has('business')){
      const target=new URL('/admin/',location.origin);target.searchParams.set('business',tenant.slug);
      const requested=new URLSearchParams(location.search).get('feature');
      if(tenant.features[requested]===true)target.searchParams.set('feature',requested);
      location.replace(target.href);return;
    }
    el('merchantInfo').textContent=tenant.name+' · '+tenant.slug+' · '+(tenant.credentialsConfigured?'LINE 憑證已保存':'尚未設定 LINE 憑證');
    const usagePeriod=el('merchantUsagePeriod');
    if(usagePeriod){renderExpirySummary(usagePeriod,tenant);usagePeriod.hidden=false;}
    const readiness=el('merchantReadiness');
    if(readiness) {
      readiness.textContent=tenant.onboarding?.adminReady?'審核已通過，已核准功能與用戶端已開放。自有 LINE 入口與通知設定可隨時保存。':tenant.onboarding?.configurationComplete
        ? 'LINE 必填設定已保存，等待平台開通商家專屬服務。尚未驗證實際 LINE 登入與訊息傳送。'
        : '管理端登入與通知由總管理員設定；請綁定自己的通知 LINE 並測試。';
    }
    const tags=el('merchantFeatures');tags.replaceChildren();
    for(const [key,label] of visibleFeatureEntries(state.features))if(tenant.features[key]){
      const tag=document.createElement('span');tag.textContent=label;tags.append(tag);
    }
    if(!tags.childNodes.length)tags.textContent='尚未核准任何業務功能';
    for(const key of lineKeys){
      const field=merchantForm.elements.namedItem(key);
      field.value=tenant.line?.[key]||'';
      const name={memberLiffId:'membership',pointsLiffId:'points',eventLiffId:'events',calendarLiffId:'calendar',bookingLiffId:'booking'}[key];
      if(name)field.required=false;
    }
    for(const key of ['channelAccessToken','channelSecret']){
      const field=merchantForm.elements.namedItem(key);field.value='';field.required=!tenant.credentialsConfigured;
    }
    el('merchantMessage').textContent='';state.merchantPending=null;
    const centralLink=el('merchantSharedLineSettings');
    if(centralLink){
      const link=document.createElement('a');
      link.href='/admin/?settings=shared&merchant='+encodeURIComponent(tenant.slug);
      link.textContent='綁定與測試管理員通知';
      link.className='business-shared-entry-link';
      // /admin/?settings=shared is an account-level route, not a tenant route.
      link.dataset.businessSwitch='true';
      centralLink.replaceChildren(link);
    }
    const deepLink=new URLSearchParams(location.search).get('feature');
    renderMerchantNav(tenant);
    selectMerchantWorkspaceTab(new URLSearchParams(location.search).get('settings')==='shared' ? 'overview' : deepLink && tenant.features?.[deepLink]===true ? 'line' : merchantWorkspaceTab);
    renderChecklist(tenant);
  }
  async function syncAssignedAdminLine(){
    if(!merchantEntry||!state.merchant||!state.idToken)return;
    const panel=el('assignedAdminLiffPanel');if(!panel)return;
    const tenant=state.merchant,verifiedToken=state.idToken;
    // jsdom/window.close() may retain defaultView while window.document is
    // already gone. Require the *current* document to still own this panel.
    const isCurrent=()=>panel.ownerDocument?.defaultView?.document===panel.ownerDocument
      &&state.merchant===tenant&&state.idToken===verifiedToken
      &&tenant.status==='active'&&!tenant.expired;
    try{
      const result=await request('platform.assigned-liff.get',{business:selectedBusiness||tenant.slug});
      // An in-flight read may finish after logout, revocation, a new tenant
      // selection, or page disposal. Never restore a stale panel or touch a
      // closed DOM, even when the prior request was authorized.
      if(!isCurrent())return;
      const assignment=result.assignment;
      state.adminLineAssignment=assignment||null;
      panel.hidden=!assignment;
      if(!assignment)return;
      const endpoint=assignment.endpointUrl||'';
      el('assignedAdminEndpoint').value=endpoint;
      el('assignedAdminCopy').disabled=!endpoint;
      el('assignedAdminChannel').textContent='總管理員設定的 Login Channel ID：'+assignment.loginChannelId+
        (assignment.confirmed?' · 已設定':' · 等待總管理員設定');
      el('assignedAdminLiffMessage').textContent=!endpoint
        ?'管理端入口尚未核發，請聯絡總管理員。'
        :assignment.confirmed?'管理端 LIFF 已由總管理員設定；可直接使用商家專屬入口。'
        :'尚待總管理員完成 LIFF 設定，無須自行回填。';

    }catch(error){
      if(!isCurrent())return;
      panel.hidden=true;
      el('merchantMessage').textContent='無法讀取管理端 LIFF 指派：'+error.message;
    }
  }
  el('assignedAdminCopy')?.addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(el('assignedAdminEndpoint').value);el('assignedAdminLiffMessage').textContent='Endpoint URL 已複製。';}
    catch{el('assignedAdminLiffMessage').textContent='無法複製，請手動選取上方網址。';}
  });
  applicationForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!applicationForm.reportValidity())return;
    const button=el('submitApplication');button.disabled=true;el('applicationMessage').textContent='正在提交申請…';
    try{
      const result=await request('platform.application.submit',{
        businessName:applicationForm.elements.namedItem('businessName').value.trim(),
        slug:applicationForm.elements.namedItem('slug').value.trim()});
      renderMine({...result,features:state.features});
      el('platformStatus').textContent='申請已送出，等待總管理員審核。';
    }catch(error){el('applicationMessage').textContent=error.message;}
    finally{button.disabled=false;}
  });
  merchantForm.addEventListener('input',()=>{
    if(merchantSaving||state.merchantPending)return;
    merchantDirty=true;
    if(el('merchantSyncStatus'))el('merchantSyncStatus').textContent='你有尚未儲存的設定。進度與清單仍依上次儲存資料顯示。';
  });
  merchantForm.addEventListener('change',()=>{if(!merchantSaving&&!state.merchantPending)merchantDirty=true;});
  merchantForm.addEventListener('submit',async event=>{
    event.preventDefault();if(merchantSaving||!state.merchant||state.merchant.status==='suspended')return;
    if(!state.merchantPending&&merchantPanel!=='shared'&&state.merchant.onboarding?.commonMissing?.length){
      selectMerchantPanel('shared');el('merchantMessage').textContent='請先完成並儲存共用 LINE 設定，再儲存功能頁。';return;
    }
    if(!state.merchantPending&&!merchantForm.reportValidity())return;
    const button=el('saveMerchantLine');button.disabled=true;el('merchantMessage').textContent='正在儲存 LINE 設定…';
    if(!state.merchantPending)state.merchantPending={
      requestId:crypto.randomUUID(),expectedVersion:state.merchant.version,
      line:Object.fromEntries(lineKeys.map(key=>[key,merchantForm.elements.namedItem(key).value.trim()])),
      credentials:{channelAccessToken:merchantForm.elements.namedItem('channelAccessToken').value.trim(),
        channelSecret:merchantForm.elements.namedItem('channelSecret').value.trim()},
    };
    merchantSaving=true;lockMerchant(true);
    try{
      const result=await request('platform.line.save',state.merchantPending);
      merchantSaving=false;
      renderMine({application:{status:'approved',businessName:result.tenant.name},tenant:result.tenant,features:state.features});
      el('merchantMessage').textContent=result.tenant.onboarding?.adminReady?'LINE 設定已安全儲存。已核准的管理功能持續可用；自有 LINE 入口與通知請依上方完整網址實際登入確認。':result.tenant.onboarding?.configurationComplete
        ?'LINE 設定已安全儲存，必填資料已齊全。下一步由平台開通商家專屬服務與完成 LINE 實測；管理業務及用戶端尚未開放。'
        :'LINE 設定已安全儲存。請依上方清單補齊其餘設定；管理業務及用戶端尚未開放。';
    }catch(error){
      el('merchantMessage').textContent=error.message;
      if(!error.uncertain)state.merchantPending=null;
      else el('merchantMessage').textContent='儲存結果尚未確認。設定已暫時鎖定，請按「重試相同儲存操作」確認結果。';
    }finally{
      merchantSaving=false;lockMerchant(Boolean(state.merchantPending));
      button.disabled=false;button.textContent=state.merchantPending?'重試相同儲存操作':'儲存此頁 LINE 設定';
    }
  });

  const merchantTitleForm=el('merchantTitleForm');
  merchantTitleForm?.addEventListener('input',()=>{
    if(titleSaving||titlePending)return;
    titleDirty=true;
    const title=merchantTitleForm.elements.namedItem('title').value.trim();
    if(el('merchantTitlePreview'))el('merchantTitlePreview').textContent=(title||state.merchant?.name||'會員系統')+'｜預約';
    if(el('merchantTitleStatus'))el('merchantTitleStatus').textContent='尚未儲存網頁抬頭。';
  });
  merchantTitleForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(titleSaving||!state.merchant||!selectedBusiness||!isV2()||state.merchant.settingsPermissions?.clientPageTitle===false)return;
    if(!titlePending){
      if(!merchantTitleForm.reportValidity())return;
      const title=merchantTitleForm.elements.namedItem('title').value.trim();
      if(Array.from(title).length>60||/[\u0000-\u001f\u007f]/.test(title)){
        el('merchantTitleStatus').textContent='顯示名稱最多 60 字，且不能包含控制字元。';return;
      }
      titlePending={requestId:crypto.randomUUID(),expectedVersion:state.merchant.version,title,business:selectedBusiness};
    }
    titleSaving=true;
    const input=merchantTitleForm.elements.namedItem('title'),button=el('saveMerchantTitle');
    input.disabled=true;button.disabled=true;el('merchantTitleStatus').textContent='正在儲存網頁抬頭…';
    try{
      const result=await request('platform.title.save',titlePending);
      const tenant=result.tenant;
      state.merchant={...state.merchant,...tenant};
      state.mineSignature=JSON.stringify(['approved',tenant.version,tenant.status,tenant.expired,state.merchant.settingsPermissions]);
      input.value=tenant.siteTitle||'';
      if(el('merchantTitlePreview'))el('merchantTitlePreview').textContent=(tenant.siteTitle||tenant.name)+'｜預約';
      if(el('merchantInfo'))el('merchantInfo').textContent=tenant.name+' · '+tenant.slug+' · '+(tenant.credentialsConfigured?'LINE 憑證已保存':'尚未設定 LINE 憑證');
      titlePending=null;titleDirty=false;
      el('merchantTitleStatus').textContent='已儲存。用戶端重新開啟或重新整理後，分頁標題會套用新名稱。其他未儲存設定請先確認版本再儲存。';
    }catch(error){
      if(error.code==='MERCHANT_SETTING_FORBIDDEN'){
        titlePending=null;titleDirty=false;input.value='';
        merchantTitleForm.hidden=true;
      }else if(error.code==='PLATFORM_CONFLICT'||error.status===409){
        titlePending=null;titleDirty=true;
        el('merchantTitleStatus').textContent='設定已由其他工作階段更新，請重新載入商家資料後再儲存。';
      }else if(error.uncertain){
        el('merchantTitleStatus').textContent='尚無法確認儲存結果；可用相同操作識別碼重試。';
      }else{
        titlePending=null;
        el('merchantTitleStatus').textContent=error.message;
      }
    }finally{
      titleSaving=false;input.disabled=false;button.disabled=false;
      button.textContent=titlePending?'重試相同儲存操作':'儲存網頁抬頭';
    }
  });

  async function refreshMine() {
    if(!merchantEntry||!state.idToken||navigator.onLine===false||refreshBusy||merchantSaving||titleSaving||(!isV2()&&state.merchantPending))return;
    if(isAccount()){await refreshAccount();return;}
    refreshBusy=true;
    try {
      const data=await request('platform.application.bootstrap');
      if(!workspaceAlive())return;
      const signature=JSON.stringify([data.application?.status,data.tenant?.version,data.tenant?.status,data.tenant?.expired,data.tenant?.settingsPermissions]);
      const accessChanged=data.application?.status!=='approved'||(data.tenant?.status==='suspended'||data.tenant?.expired)
        ||JSON.stringify(data.tenant?.features)!==JSON.stringify(state.merchant?.features)
        ||JSON.stringify(data.tenant?.settingsPermissions)!==JSON.stringify(state.merchant?.settingsPermissions);
      if(signature!==state.mineSignature){
        if((merchantDirty||state.merchantPending||titleDirty||titlePending)&&!accessChanged){
          latestMine=data;
          if(el('merchantSyncStatus'))el('merchantSyncStatus').textContent='偵測到較新的已儲存設定。你的草稿已保留；儲存前請載入最新設定，避免覆蓋。';
          if(el('reloadMerchantSettings'))el('reloadMerchantSettings').hidden=false;
        }else {renderMine(data);if(typeof syncAssignedAdminLine==='function')void syncAssignedAdminLine();}
      }
      el('platformStatus').textContent=data.application?.status==='pending'?'申請已送出，等待總管理員審核。':'已更新目前的功能權限。';
    }catch(error){if(workspaceAlive())el('platformStatus').textContent=error.message;}
    finally{refreshBusy=false;}
  }
  el('refreshApplication')?.addEventListener('click',()=>void refreshMine());
  el('reloadMerchantSettings')?.addEventListener('click',()=>{
    if(latestMine&&window.confirm('捨棄尚未儲存的設定，載入最新版本？')){renderMine(latestMine);void syncAssignedAdminLine();}
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(merchantEntry)void refreshMine();else void refreshRoot();}});
  window.addEventListener('online',()=>{if(!document.hidden){if(merchantEntry)void refreshMine();else void refreshRoot();}});
  window.addEventListener('focus',()=>{if(!merchantEntry&&!document.hidden)void refreshRoot();});
  window.addEventListener('pagehide',()=>{if(refreshTimer)clearInterval(refreshTimer);});
  window.addEventListener('pageshow',event=>{if(event.persisted&&merchantEntry){showLoginGate('正在重新確認 LINE 身分…');void start();}});
  async function start() {
    try {
      try {
        const response=await fetch('../config/config.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw new Error();
        state.config=await response.json();
      } catch {
        throw new Error('無法讀取平台公開設定，請確認連線後重新整理。');
      }
      if(merchantEntry&&!selectedBusiness){
        // Only the unscoped /admin/ portal uses the root-owned global LIFF.
        // Merchants keep their independently assigned LIFF and never depend on
        // this public singleton being available before their own login.
        // Never initialize the stale, built-in Channel after a root rotation.
        const login=await request('platform.admin-login.public');
        if(!/^\d{10}-[A-Za-z0-9_-]+$/.test(login?.adminLiffId||''))
          throw new Error('無法確認共用管理員 LIFF，請聯絡總管理員。');
        state.config.adminLiffId=login.adminLiffId;
      }
      if(isV2()&&merchantEntry&&selectedBusiness){
        if(typeof window.BusinessContext?.configure!=='function')throw new Error('無法載入所選商家的登入設定。');
        state.config=await window.BusinessContext.configure({...state.config});
      }
      if(isV2()&&merchantEntry){const subtitle=document.querySelector('header.topbar p:last-child');if(subtitle)subtitle.textContent=selectedBusiness?'此頁設定所選商家的 LINE。返回我的商家可切換其他商家。':'先完成管理員資格，再獨立申請商家。選擇商家後可管理內容或設定 LINE。';}
      const platformLiffId=String((merchantEntry?state.config.adminLiffId:state.config.platformLiffId) || '').trim();
      const merchantLiffPattern=isV2()&&selectedBusiness?/^\d{5,30}-[A-Za-z0-9_-]+$/:/^\d{10}-[A-Za-z0-9_-]+$/;
      if(!(merchantEntry?merchantLiffPattern:/^\d{10}-[A-Za-z0-9_-]+$/).test(platformLiffId))throw new Error(merchantEntry?'尚未正確設定一般管理員 LIFF ID。':'尚未正確設定總管理員專用 LIFF ID。');
      window.MemberSystem.validateConfig({...state.config,adminLiffId:platformLiffId},'admin');
      if(!window.liff)throw new Error('LIFF SDK 載入失敗，請確認網路後重試。');
      let initTimer;
      try {
        await Promise.race([window.liff.init({liffId:platformLiffId}),new Promise((_,reject)=>{initTimer=setTimeout(()=>reject(new Error('LINE 初始化逾時，請重新開啟此頁面。')),8000);})]);
      } catch {throw new Error(merchantEntry?'一般管理員 LIFF 初始化失敗，請確認 Endpoint URL 與網路。':'總管理員 LIFF 初始化失敗，請確認 Endpoint URL 與網路。');}
      finally {clearTimeout(initTimer);}
      const returnedFromLine=consumeLoginReturn();
      const inLiffClient=window.liff.isInClient();
      if(!window.liff.isLoggedIn()) {
        if(returnedFromLine || rejectedLoginReturn) {
          showLoginGate('LINE 登入未完成，請重新開啟頁面。');
          return;
        }
        if(inLiffClient){
          // LIFF browser signs in during init; a failed first initialization
          // gets one automatic reload. liff.login() must not be called in LIFF.
          if(markAutomaticLoginAttempt()) {
            if(merchantEntry) {
              el('platformStatus').textContent='正在重新初始化 LINE 登入…';
              window.location.reload();
            } else freshLineLogin();
            return;
          }
          showLoginGate('LINE 登入未完成，請在 LINE 中重新開啟此頁面。');
          return;
        }
        // A cancelled/failed external LINE callback must not cause a redirect loop.
        if(!markAutomaticLoginAttempt()) {
          showLoginGate('LINE 登入未完成，請重新開啟頁面。');
          return;
        }
        el('platformStatus').textContent='正在前往 LINE 登入…';
        // An external-browser login initiated from a truly signed-out state
        // also counts as this visit's fresh LINE authentication.
        try { window.sessionStorage.setItem(LOGIN_RETURN_KEY,String(Date.now())); }
        catch { throw new Error('無法保存 LINE 登入回跳狀態，請允許此網站使用分頁儲存空間。'); }
        try { window.liff.login(); }
        catch {
          window.sessionStorage.removeItem(LOGIN_RETURN_KEY);
          showLoginGate('無法啟動 LINE 登入，請重新開啟頁面。');
        }
        return;
      }
      state.idToken=window.liff.getIDToken() || '';
      if(!state.idToken) {
        showLoginGate('無法取得 LINE 身分憑證，請確認 LIFF 已開通 openid 權限，並重新開啟頁面。');
        return;
      }
      // Every external entry, including the general-admin portal, must complete
      // this visit's fresh LINE redirect before using any previously cached token.
      // LIFF in-app browsing is verified by liff.init() + the server bootstrap:
      // liff.login() is unsupported in the LINE client.
      if(!inLiffClient && !returnedFromLine) {
        if(!rejectedLoginReturn && markAutomaticLoginAttempt()) {
          freshLineLogin();
        } else {
          showLoginGate(rejectedLoginReturn
            ? 'LINE 登入回跳已過期，請重新開啟頁面。'
            : 'LINE 驗證未完成，請重新開啟頁面。');
        }
        return;
      }
      if(merchantEntry){
        // A verified LINE visit is not consent to apply; only the form submits a review request.
        let data;
        if(isAccount()){data={accountLoaded:await refreshAccount()};}
        else{data=await request('platform.application.bootstrap');renderMine(data);if(typeof syncAssignedAdminLine==='function')void syncAssignedAdminLine();}
        clearLoginGate();
        if(isV2()&&selectedBusiness&&el('backToMyMerchants'))el('backToMyMerchants').hidden=false;
        // Clear only after LINE and server verification have both succeeded.
        try { window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY); } catch {}
        if(data.accountLoaded!==false)el('platformStatus').textContent=data.profile?.displayName?'管理員 '+data.profile.displayName+'，已登入。':'已確認 LINE 身分。';
        if(refreshTimer)clearInterval(refreshTimer);
        refreshTimer=setInterval(()=>{if(!document.hidden)void refreshMine();},15000);
        return;
      }
      if(rootMerchantSurface!==null){
        clearLoginGate();
        rootBrowseReady=true;
        await openRootMerchantEntry();
        try { window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY); } catch {}
        return;
      }
      const data=await refresh();
      clearLoginGate();
      for(const [key,label] of visibleFeatureEntries(data.features)) {const wrap=document.createElement('label');const input=document.createElement('input');input.type='checkbox';input.dataset.feature=key;wrap.append(input,document.createTextNode(label));el('featureFields').append(wrap);}
      el('platformWorkspace').hidden=false;
      void loadRootDesk();
      void loadGlobalLogin().catch(error=>{
        el('globalAdminLoginSave').disabled=true;
        el('globalAdminLoginMessage').textContent='讀取全域共用 LIFF 失敗：'+error.message;
      });
      void refreshMerchantOperatorReview();
      try{const assigned=await request('platform.root.admin-line.assignments');state.adminLineAssignments=assigned.assignments||[];state.adminLineEndpoints=assigned.endpoints||[];state.adminNoticeLogins=assigned.recipientLogins||[];}
      catch(error){el('platformStatus').textContent='LINE 指派資料暫時無法讀取：'+error.message;}
      if(!isV2())el('platformStatus').textContent=`總管理員 ${data.profile.displayName}，已登入。`;
      if(refreshTimer)clearInterval(refreshTimer);
      refreshTimer=setInterval(()=>{if(!document.hidden)void refreshRoot();},5000);
      try { window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY); } catch {}
    } catch(error){
      if(error.code==='PLATFORM_ADMIN_REQUIRED'&&!merchantEntry) {
        showAuthorizationDenied();
        return;
      }
      showLoginGate(['AUTH_INVALID','AUTH_REQUIRED'].includes(error.code)
        ? (merchantEntry?'一般管理員 LINE 身分驗證未通過，請重新登入。':'總管理員 LINE 身分驗證未通過，請使用專用 LINE 登入。')
        : error?.message || 'LINE 驗證尚未完成，請檢查網路後手動重試。');

    }
  }
  void start();
})();
