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
  let rootBrowseGeneration=0,rootBrowseReady=false,rootCanEnterMerchant=false,rootCanManageRelay=false;
  const rootMerchantHref=(surface,merchant)=>'/platform/?'+new URLSearchParams({merchantView:surface,merchant});
  const rootWorkbenchSurface=!merchantEntry?currentQuery.get('openWorkbench'):null;
  const rootWorkbenchSlug=rootWorkbenchSurface!==null?currentQuery.get('merchant'):null;
  const rootWorkbenchPrepare=currentQuery.get('prepareTechnicians')==='1';
  const rootWorkbenchFeaturePreparation=currentQuery.get('prepareFeatures')==='1';
  let openingNativeMerchant=false;
  async function openNativeMerchant(surface,business,{replace=false,prepareTechnicians=false,prepareFeatures=false}={}) {
    if(openingNativeMerchant)return;
    const credential=state.idToken;
    if(!credential||!window.NativeMerchantWorkbench)throw Error('無法確認總管理員身分，請重新開啟。');
    openingNativeMerchant=true;
    try {
      const path=await window.NativeMerchantWorkbench.prepare({business,surface,request,prepareTechnicians,prepareFeatures});
      if(!workspaceAlive()||document.hidden||state.idToken!==credential){
        window.NativeMerchantWorkbench.discard();
        throw Error('商家入口已變更，請再開啟一次。');
      }
      if(replace)location.replace(path);
      else location.assign(path);
    }finally{openingNativeMerchant=false;}
  }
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
    booking:'預約',technician:'技師',memberLineSettings:'LINE 設定',clientPageTitle:'網頁抬頭',merchantName:'修改商家名稱',
  });
  const permissionLabel=(key,fallback=key)=>Object.hasOwn(rootPermissionLabels,key)?rootPermissionLabels[key]:fallback;
  const isV2=()=>state.config?.merchantApprovalVersion===2;
  const isAccount=()=>merchantEntry&&isV2()&&!selectedBusiness;
  let adminIdleScope=null;
  let refreshTimer=null,refreshBusy=false,rootRefreshBusy=false,rootManualQueued=false,rootSnapshot='',rootRevision=0,platformReentryGeneration=0;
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
    window.MerchantNameEditor?.close();
    stopQualificationSync();
    state.idToken='';
    rootBrowseReady=false;clearRootMerchantEntry();
    window.RootSharedFrontdeskSettings?.clear();
    rootCanManageRelay=false;window.RootMobilerunSettings?.clear();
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
    if(reviewSelection)closeV2Review();
    if(isV2()){clearAccount();clearPrivateMerchant();state.qualification=null;state.qualifications=[];state.tenants=[];state.applications=[];el('tenantList')?.replaceChildren();el('applicationList')?.replaceChildren();el('qualificationList')?.replaceChildren();}
    for(const key of ['channelAccessToken','channelSecret']) {
      const field=el('merchantLineForm')?.elements.namedItem(key);if(field)field.value='';
    }
    if(el('onboardingJourney'))el('onboardingJourney').hidden=true;
    for(const id of ['tenantDialog','approvalDialog','grantDialog','expiryDialog','v2ReviewDialog','merchantOperatorReview','merchantApplicationDialog','portalIdleDialog']) {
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
    window.MerchantNameEditor?.close();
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
  let rootSettingsState=null;
  const rootDisplaySurfaces=['membership','points','events','calendar','booking'];
  const rootCadenceFields=['startStep','durationMin','durationMax','durationStep'];
  function clearRootMerchantEntry(){
    rootBrowseGeneration++;
    rootSettingsState=null;
    if(el('rootMerchantEntry'))el('rootMerchantEntry').hidden=true;
    el('rootMerchantEntrySummary')?.replaceChildren();
    for(const id of ['rootMerchantDisplayForm','rootMerchantFrontdeskForm','rootMerchantRejectionForm','rootMerchantTechnicianLeaveForm','rootMerchantBookingMessagesForm','rootMerchantBookingCommonForm','rootMerchantFrontdeskShareForm','rootMerchantModuleLoginForm','rootMerchantModuleNotifyForm']){
      const target=el(id);
      if(target){target.reset();target.hidden=true;target.querySelector('button[type="submit"]').disabled=false;}
    }
    if(el('rootMerchantBookingMessages'))el('rootMerchantBookingMessages').hidden=true;
    if(el('rootMerchantLoadBookingMessages'))el('rootMerchantLoadBookingMessages').disabled=false;
    if(el('rootMerchantTicketRules'))el('rootMerchantTicketRules').hidden=true;
    if(el('rootMerchantLoadTicketRule'))el('rootMerchantLoadTicketRule').disabled=false;
    if(el('rootMerchantTicketRule')){el('rootMerchantTicketRule').replaceChildren();el('rootMerchantTicketRule').disabled=false;}
    if(el('rootMerchantTiers'))el('rootMerchantTiers').hidden=true;
    if(el('rootMerchantLoadTiers'))el('rootMerchantLoadTiers').disabled=false;
    el('rootMerchantTierRows')?.replaceChildren();
    if(el('rootMerchantTerms'))el('rootMerchantTerms').hidden=true;
    if(el('rootMerchantTermsChoice'))el('rootMerchantTermsChoice').hidden=true;
    if(el('rootMerchantTermsSelect')){el('rootMerchantTermsSelect').replaceChildren();el('rootMerchantTermsSelect').disabled=false;}
    if(el('rootMerchantLoadTerms'))el('rootMerchantLoadTerms').disabled=false;
    if(el('rootMerchantModuleLine'))el('rootMerchantModuleLine').hidden=true;
    if(el('rootMerchantLineFeature')){el('rootMerchantLineFeature').replaceChildren();el('rootMerchantLineFeature').disabled=false;}
    if(el('rootMerchantLoadModuleLine'))el('rootMerchantLoadModuleLine').disabled=false;
    if(el('rootMerchantTechnicianLine'))el('rootMerchantTechnicianLine').hidden=true;
    if(el('rootMerchantLoadTechnicianLine'))el('rootMerchantLoadTechnicianLine').disabled=false;
    if(el('rootMerchantDeskLine'))el('rootMerchantDeskLine').hidden=true;
    if(el('rootMerchantLoadDeskLine'))el('rootMerchantLoadDeskLine').disabled=false;
    if(el('rootMerchantFrontdeskShare'))el('rootMerchantFrontdeskShare').hidden=true;
    if(el('rootMerchantLoadFrontdeskShare'))el('rootMerchantLoadFrontdeskShare').disabled=false;
    if(el('rootMerchantFrontdeskShareState'))el('rootMerchantFrontdeskShareState').textContent='';
    for(const id of ['rootMerchantBookingTypeOrdering','rootMerchantPointCardOrdering']){
      const editor=el(id);
      if(editor){editor.hidden=true;editor.open=false;editor.lastElementChild.replaceChildren();}
    }
    if(el('rootMerchantPrices')){
      const form=el('rootMerchantPricesForm'),pick=el('rootMerchantPriceService');
      el('rootMerchantPrices').hidden=el('rootMerchantPriceChoice').hidden=form.hidden=true;
      el('rootMerchantLoadPrices').disabled=pick.disabled=form.querySelector('fieldset').disabled=false;
      form.reset();pick.replaceChildren();el('rootMerchantPricePublications').replaceChildren();
    }
    if(el('rootMerchantGrantMessages')){
      const form=el('rootMerchantGrantMessagesForm');
      el('rootMerchantGrantMessages').hidden=form.hidden=true;
      el('rootMerchantLoadGrantMessages').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.presetId.replaceChildren();
    }
    if(el('rootMerchantFixedTickets')){
      const form=el('rootMerchantFixedTicketsForm');
      el('rootMerchantFixedTickets').hidden=form.hidden=true;
      el('rootMerchantLoadFixedTickets').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.templateId.replaceChildren();el('rootMerchantFixedTicketLocationRows').replaceChildren();
    }
    if(el('rootMerchantMemberActivities')){
      const form=el('rootMerchantMemberActivitiesForm');
      el('rootMerchantMemberActivities').hidden=form.hidden=true;
      el('rootMerchantLoadMemberActivities').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.activityId.replaceChildren();el('rootMerchantMemberActivityOfferRules').replaceChildren();
    }
    if(el('rootMerchantEventTickets')){
      const form=el('rootMerchantEventTicketsForm');
      el('rootMerchantEventTickets').hidden=form.hidden=true;
      el('rootMerchantLoadEventTickets').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.ticketId.replaceChildren();
      for(const id of ['rootMerchantEventLocationRows','rootMerchantEventPrizeRows','rootMerchantEventOfferRules'])
        el(id).replaceChildren();
    }
    if(el('rootMerchantPointTicketTemplates')){
      const form=el('rootMerchantPointTicketTemplatesForm');
      el('rootMerchantPointTicketTemplates').hidden=form.hidden=true;
      el('rootMerchantLoadPointTicketTemplates').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.ticketId.replaceChildren();
      el('rootMerchantPointTicketLocationRows').replaceChildren();
      el('rootMerchantPointTicketPrizeRows').replaceChildren();
    }
    if(el('rootMerchantNoShow')){
      const form=el('rootMerchantNoShowForm');
      el('rootMerchantNoShow').hidden=form.hidden=true;
      el('rootMerchantLoadNoShow').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();
    }
    if(el('rootMerchantBookingResources')){
      const form=el('rootMerchantBookingResourcesForm');
      el('rootMerchantBookingResources').hidden=form.hidden=true;
      el('rootMerchantLoadBookingResources').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.primaryTechnicianId.replaceChildren();
      el('rootMerchantActivityExclusiveChoices').replaceChildren();
      el('rootMerchantActivityExclusiveField').hidden=true;
      el('rootMerchantLegacyPrimaryField').hidden=false;
      form.elements.primaryTechnicianId.disabled=false;
    }
    if(el('rootMerchantPointCards')){
      const form=el('rootMerchantPointCardsForm');
      el('rootMerchantPointCards').hidden=form.hidden=true;
      el('rootMerchantLoadPointCards').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.cardId.replaceChildren();
      el('rootMerchantPointRewards').replaceChildren();
    }
    if(el('rootMerchantTechnicianRoster')){
      const form=el('rootMerchantTechnicianRosterForm');
      el('rootMerchantTechnicianRoster').hidden=form.hidden=true;
      el('rootMerchantLoadTechnicianRoster').disabled=form.querySelector('fieldset').disabled=false;
      form.reset();form.elements.technicianId.replaceChildren();
      el('rootMerchantTechnicianRosterServices').replaceChildren();
    }
    if(el('rootMerchantTechnicianSchedule')){
      el('rootMerchantTechnicianSchedule').hidden=true;
      el('rootMerchantTechnicianScheduleList').disabled=false;
      el('rootMerchantTechnicianScheduleChoice').hidden=true;
      const pick=el('rootMerchantTechnicianScheduleId');
      pick.replaceChildren();pick.disabled=false;
      el('rootMerchantTemporaryEdit').hidden=true;
      el('rootMerchantTechnicianParametersForm').querySelector('[data-inherited-buffer] span').textContent='';
      for(const id of ['rootMerchantTechnicianScheduleForm','rootMerchantTechnicianVacationForm','rootMerchantTechnicianParametersForm']){
        const form=el(id);form.reset();form.hidden=true;form.querySelector('fieldset').disabled=false;
      }
      el('rootMerchantTechnicianVacationDays').replaceChildren();
      el('rootMerchantTechnicianVacationDraft').textContent='';
    }
    if(el('rootMerchantReceiptPolicy'))el('rootMerchantReceiptPolicy').hidden=true;
    if(el('rootMerchantLoadReceiptPolicy'))el('rootMerchantLoadReceiptPolicy').disabled=false;
    if(el('rootMerchantReceiptPolicyForm')){
      const form=el('rootMerchantReceiptPolicyForm');
      form.hidden=true;form.reset();form.querySelector('fieldset').disabled=false;
      el('rootMerchantReceiptLocationRows').replaceChildren();
    }
    if(el('rootMerchantCatalog'))el('rootMerchantCatalog').hidden=true;
    if(el('rootMerchantLoadCatalog'))el('rootMerchantLoadCatalog').disabled=false;
    if(el('rootMerchantBookingTypeForm')){
      const form=el('rootMerchantBookingTypeForm');
      form.hidden=true;form.reset();form.querySelector('fieldset').disabled=false;
      form.elements.typeId.replaceChildren();form.elements.pointCardId.replaceChildren();
    }
    if(el('rootMerchantCatalogForm')){
      const form=el('rootMerchantCatalogForm');
      form.hidden=true;form.reset();form.querySelector('fieldset').disabled=false;
      form.elements.serviceId.replaceChildren();form.elements.typeId.replaceChildren();
    }
    if(el('rootMerchantBookingCommon'))el('rootMerchantBookingCommon').hidden=true;
    if(el('rootMerchantLoadBookingCommon'))el('rootMerchantLoadBookingCommon').disabled=false;
    el('rootLeaveWindows')?.replaceChildren();el('rootLeaveQuotas')?.replaceChildren();
    for(const id of ['rootLeaveLegacy','rootLeaveSaved','rootLeaveDraft'])el(id)?.replaceChildren();
    el('rootFrontdeskNewReasons')?.replaceChildren();el('rootFrontdeskModificationReasons')?.replaceChildren();
    const visibility=el('rootMerchantVersionVisibility');
    for(const label of visibility?.querySelectorAll('label')||[])label.remove();
    if(el('rootMerchantSettingsStatus'))el('rootMerchantSettingsStatus').textContent='';
    if(el('rootMerchantSettingsReload'))el('rootMerchantSettingsReload').hidden=true;
  }
  function addRootRejectionReason(kind,value={}){
    const modifying=kind==='modification';
    const parent=el(modifying?'rootFrontdeskModificationReasons':'rootFrontdeskNewReasons');
    if(parent.childElementCount>=30){el('rootMerchantSettingsStatus').textContent='每種拒絕原因最多 30 筆。';return null;}
    const row=document.createElement('fieldset'),legend=document.createElement('legend');
    legend.textContent='拒絕原因';row.append(legend);
    row.dataset.reasonId=value.id||'custom_'+crypto.randomUUID();
    for(const [key,title,type,limit] of [
      ['label','原因名稱','text',120],['memberDescription','顯示給會員的說明','textarea',400],
      ['requiresConflictTime','需登記衝突預約時間','checkbox'],['hasVacationTechnicians','需選擇休假技師','checkbox']]){
      const label=document.createElement('label'),control=document.createElement(type==='textarea'?'textarea':'input');
      label.textContent=title;
      if(type!=='textarea')control.type=type;
      control.dataset.key=key;
      if(type==='checkbox')control.checked=value[key]===true;
      else{control.value=value[key]||'';control.maxLength=limit;control.required=true;}
      label.append(control);row.append(label);
    }
    const remove=document.createElement('button');
    remove.type='button';remove.className='secondary';remove.textContent='移除此原因';
    remove.addEventListener('click',()=>{
      row.remove();el(modifying?'rootAddModificationRejectionReason':'rootAddNewRejectionReason').focus();
    });
    row.append(remove);parent.append(row);
    return row;
  }
  const shiftLabel=shift=>shift.startTime+'–'+(shift.endTime<=shift.startTime?'隔日 ':'')+shift.endTime;
  function rootLeaveDraft(){
    const enabled=el('rootMerchantTechnicianLeaveForm').elements.leaveEnabled.checked;
    el('rootLeaveDraft').textContent='有未儲存修改 · '+(enabled?'儲存後啟用':'儲存後停用，保留原設定');
  }
  function rootLeaveSummary(policy){
    el('rootLeaveDraft').textContent='';
    el('rootLeaveSaved').textContent=['已儲存',policy.enabled?'已啟用':'未啟用',
      policy.maxMonths==null?'不限制月份':'最遠到 '+policy.maxMonths+' 個月後的月底',
      ...(policy.restrictWindows?(policy.windows?.length?policy.windows.map(item=>item.opensAt.replace('T',' ')+' 至 '+item.closesAt.replace('T',' ')):['未開放自行排休']):['不限制開放時段']),
      ...(policy.shiftQuotas||[]).map(item=>shiftLabel(item)+' 最多 '+item.maxPeople+' 人')].join(' · ');
  }
  function addRootLeaveRow(kind,value={}){
    const parent=el(kind==='window'?'rootLeaveWindows':'rootLeaveQuotas');
    const limit=kind==='window'?32:128;
    if(parent.childElementCount>=limit){el('rootMerchantSettingsStatus').textContent='此組最多 '+limit+' 筆。';return null;}
    const fields=kind==='window'?
      [['opensAt','開放開始','datetime-local'],['closesAt','開放截止','datetime-local']]
      :[['maxPeople','最多可休假人數','number']];
    const row=document.createElement('fieldset'),legend=document.createElement('legend');
    legend.textContent=kind==='window'?'開放時段':'人數限制';row.append(legend);
    if(kind==='quota'){
      const label=document.createElement('label'),select=document.createElement('select');
      label.textContent='上班時段';select.required=true;
      const key=q=>q.startTime+'|'+q.endTime,selected=value.startTime?key(value):'';
      const used=new Set([...parent.querySelectorAll('select')].map(item=>item.value));
      for(const shift of rootSettingsState.shifts)select.add(new Option(shiftLabel(shift),key(shift)));
      if(selected&&![...select.options].some(option=>option.value===selected))
        select.add(new Option(shiftLabel(value)+'（原班別）',selected));
      select.value=selected||[...select.options].find(option=>!used.has(option.value))?.value||'';
      if(!select.value)return;
      const showShift=()=>{
        const shift=select.selectedOptions[0]?.textContent;
        legend.textContent=shift?'人數限制 · '+shift:'人數限制';
      };
      select.addEventListener('change',showShift);
      showShift();
      label.append(select);row.append(label);
    }
    for(const [key,title,type] of fields){
      const label=document.createElement('label'),input=document.createElement('input');
      label.textContent=title;
      input.type=type;input.dataset.key=key;input.value=value[key]??'';input.required=true;
      if(type==='number'){input.min='0';input.max='999';input.step='1';}
      label.append(input);row.append(label);
    }
    const remove=document.createElement('button');
    remove.type='button';remove.className='secondary';
    remove.textContent=kind==='window'?'移除此開放時段':'移除此人數限制';
    remove.addEventListener('click',()=>{row.remove();rootLeaveDraft();el(kind==='window'?'rootLeaveAddWindow':'rootLeaveAddQuota').focus();});
    row.append(remove);parent.append(row);
    return row;
  }
  const rootBookingMessageFields=['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage'];
  const rootBookingCommonFields=['pendingBookingLimit','slotIntervalMinutes','minAdvanceDays','maxAdvanceDays','phoneBookingNumber','ticketBookingRequired'];
  async function loadRootMerchantBookingSettings(common=false){
    const section=common?'Common':'Messages',group=common?'booking-common':'booking-messages';
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||rootMerchantSurface!=='admin'||document.hidden||el('rootMerchantBooking'+section).hidden)return;
    const button=el('rootMerchantLoadBooking'+section),status=el('rootMerchantSettingsStatus');
    const form=el('rootMerchantBooking'+section+'Form'),generation=rootBrowseGeneration;
    snapshot.busy=true;button.disabled=true;status.textContent='正在讀取預約訊息…';
    try{
      const data=await request('platform.root.merchant-entry.'+group+'.get',{business:rootMerchantSlug});
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      const values=common?data?.settings:data?.messages;
      if(data?.business!==rootMerchantSlug||typeof data.updatedAt!=='string'||!values)
        throw new Error('無法確認預約設定版本。');
      snapshot[common?'commonUpdatedAt':'messagesUpdatedAt']=data.updatedAt;
      for(const key of common?rootBookingCommonFields:rootBookingMessageFields){
        const input=form.elements[key];
        if(input.type==='checkbox')input.checked=values[key]===true;
        else input.value=values[key]??'';
      }
      form.hidden=false;status.textContent=common?'已載入共用預約設定。':'已載入預約訊息。';
    }catch(error){
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      if(error?.status===403||error?.status===401){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      status.textContent=error?.message||'無法載入預約訊息。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;button.disabled=false;}
    }
  }
  function paintRootFrontdeskShare(data,snapshot){
    if(data?.business!==rootMerchantSlug||!Number.isSafeInteger(data.sourceVersion)
      ||!Number.isSafeInteger(data.displayNameVersion))throw new Error('無法確認共用櫃檯設定版本。');
    const form=el('rootMerchantFrontdeskShareForm');
    snapshot.share=data;
    el('rootMerchantFrontdeskShareState').textContent=data.isSource?'此商家是總管理員指定的共用來源。':
      data.sourceReady?`共用來源：${data.sourceName||'已指定'}`:'共用來源尚未就緒。';
    el('rootMerchantFrontdeskAdoptLabel').hidden=data.isSource===true;
    form.elements.enabled.checked=data.selected===true;
    form.elements.displayName.value=data.displayName||'';
    form.elements.displayName.required=data.isSource===true||data.selected===true;
    form.hidden=false;
  }
  async function rootFrontdeskShareRequest(event,write=false){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='frontdesk'||el('rootMerchantFrontdeskShare').hidden)return;
    const form=el('rootMerchantFrontdeskShareForm'),status=el('rootMerchantSettingsStatus');
    const reload=el('rootMerchantLoadFrontdeskShare'),button=form.querySelector('button[type="submit"]');
    const generation=rootBrowseGeneration,payload={business:rootMerchantSlug};
    if(write){
      if(!snapshot.share||form.hidden)return;
      Object.assign(payload,{kind:snapshot.share.isSource?'label':'choice',sourceVersion:snapshot.share.sourceVersion,
        displayNameVersion:snapshot.share.displayNameVersion,enabled:form.elements.enabled.checked,
        displayName:form.elements.displayName.value});
    }
    snapshot.busy=true;reload.disabled=true;button.disabled=true;
    status.textContent=write?'正在儲存共用櫃檯設定…':'正在讀取共用櫃檯設定…';
    try{
      const data=await request('platform.root.merchant-entry.frontdesk-share.'+(write?'save':'get'),payload);
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      paintRootFrontdeskShare(data,snapshot);
      status.textContent=write?'已儲存此商家的設定。':'已載入共用櫃檯設定。';
    }catch(error){
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      if(error?.status===403||error?.status===401){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      status.textContent=error?.uncertain?'儲存結果尚未確認，請重新載入共用櫃檯設定。':error?.message||'無法處理共用櫃檯設定。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;reload.disabled=false;button.disabled=false;}
    }
  }
  function updateRootNotifyMode(){
    const settings=el('rootMerchantModuleNotifyForm'),custom=el('rootMerchantModuleNotifyCustom');
    custom.disabled=custom.hidden=settings.elements.mode.value!=='custom';
    if(custom.hidden)settings.elements.channelAccessToken.value='';
  }
  function clearRootModuleLine(snapshot){
    if(snapshot)snapshot.line=null;
    for(const id of ['rootMerchantModuleLoginForm','rootMerchantModuleNotifyForm']){
      const form=el(id);form.reset();form.hidden=true;form.querySelector('button[type="submit"]').disabled=false;
    }
  }
  function paintRootModuleLine(data,snapshot,feature){
    if(data?.business!==rootMerchantSlug||data.feature!==feature||!Number.isSafeInteger(data.version))
      throw new Error('無法確認目前用戶端的 LINE 設定。');
    clearRootModuleLine(snapshot);
    snapshot.line=data;
    const login=el('rootMerchantModuleLoginForm'),notify=el('rootMerchantModuleNotifyForm');
    for(const key of ['memberChannelId','memberLiffId','messagingChannelId'])login.elements[key].value=data[key]??'';
    login.hidden=false;
    if(data.allowMemberNotification===true){
      notify.elements.mode.value=data.notification?.mode||'inherit';
      notify.elements.messagingChannelId.value=data.notification?.channelId||'';
      updateRootNotifyMode();notify.hidden=false;
    }
  }
  async function rootModuleLineRequest(event,mode='load'){
    event?.preventDefault();
    const snapshot=rootSettingsState,selector=el('rootMerchantLineFeature');
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='admin'||el('rootMerchantModuleLine').hidden)return;
    const feature=selector.value,write=mode!=='load',generation=rootBrowseGeneration;
    if(!rootDisplaySurfaces.includes(feature)||(write&&snapshot.line?.feature!==feature))return;
    const login=el('rootMerchantModuleLoginForm'),notify=el('rootMerchantModuleNotifyForm');
    const status=el('rootMerchantSettingsStatus'),load=el('rootMerchantLoadModuleLine');
    const payload={business:rootMerchantSlug,feature};
    if(write){
      Object.assign(payload,{requestId:crypto.randomUUID(),expectedVersion:snapshot.line.version});
      const form=mode==='login'?login:notify;
      const keys=mode==='login'?['memberChannelId','memberLiffId','messagingChannelId','channelAccessToken','channelSecret']:
        ['mode','messagingChannelId','channelAccessToken'];
      for(const key of keys)payload[key]=form.elements[key].value;
    }else clearRootModuleLine(snapshot);
    const action=mode==='load'?'module-line.get':mode==='login'?'module-line.save':'module-notification.save';
    const buttons=[login,notify].map(form=>form.querySelector('button[type="submit"]'));
    snapshot.busy=true;selector.disabled=true;load.disabled=true;buttons.forEach(button=>{button.disabled=true;});
    status.textContent=write?'正在驗證並儲存 LINE 設定…':'正在讀取此用戶端的 LINE 設定…';
    try{
      const data=await request('platform.root.merchant-entry.'+action,payload);
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      paintRootModuleLine(data,snapshot,feature);
      if(write&&payload.expectedVersion===snapshot.version)snapshot.version=data.version;
      status.textContent=write?'已儲存此商家的設定。':'已載入此用戶端的 LINE 設定。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.code==='PLATFORM_CONFLICT')clearRootModuleLine(snapshot);
      status.textContent=error?.uncertain?'儲存結果尚未確認。請重新載入 LINE 設定後再操作。':error?.message||'LINE 設定未完成。';
    }finally{
      if(snapshot===rootSettingsState){
        snapshot.busy=false;selector.disabled=false;load.disabled=false;
        buttons.forEach(button=>{button.disabled=false;});
      }
    }
  }
  function updateRootDeskLineMode(){
    const settings=el('rootMerchantDeskLineForm'),mode=settings.elements.notificationSource.value;
    const custom=el('rootMerchantDeskLineOwn'),borrowed=el('rootMerchantDeskLineBorrowed');
    custom.disabled=custom.hidden=mode!=='custom';
    borrowed.hidden=settings.elements.sourceTenantId.disabled=mode!=='borrowed';
    settings.elements.sourceTenantId.required=mode==='borrowed';
    if(custom.hidden)settings.elements.channelAccessToken.value='';
  }
  function paintRootDeskLine(data,snapshot){
    if(data?.business!==rootMerchantSlug||!Number.isSafeInteger(data.version)||!data.frontdesk||!data.notificationSource)
      throw new Error('無法確認此商家的櫃檯 LINE 設定。');
    snapshot.deskLine=data;
    const form=el('rootMerchantDeskLineForm'),f=data.frontdesk,s=data.notificationSource;
    const currentMode=['custom','default','borrowed'].includes(s.mode)?s.mode:'custom';
    for(const key of ['loginChannelId','liffId','messagingChannelId'])form.elements[key].value=f[key]||'';
    form.elements.channelAccessToken.value='';
    form.elements.enabled.checked=f.enabled===true;
    form.elements.sharedNotificationOnly.checked=f.sharedNotificationOnly===true;
    form.elements.notificationSource.value=currentMode;
    form.elements.notificationSource.querySelector('[value="default"]').disabled=currentMode!=='default'&&(!s.defaultAvailable||s.isMerchantSharedSource);
    const targets=form.elements.sourceTenantId;
    targets.replaceChildren();
    for(const choice of s.offeredShares||[]){
      const option=document.createElement('option');option.value=choice.sourceTenantId;
      option.textContent=choice.sourceName||'已授權來源';targets.append(option);
    }
    if(currentMode==='borrowed'&&s.borrowedSourceTenantId&&![...targets.options].some(o=>o.value===s.borrowedSourceTenantId)){
      const option=document.createElement('option');option.value=s.borrowedSourceTenantId;
      option.textContent='目前來源（授權未就緒）';targets.append(option);
    }
    form.elements.notificationSource.querySelector('[value="borrowed"]').disabled=currentMode!=='borrowed'&&(!targets.options.length||s.isMerchantSharedSource);
    if(s.borrowedSourceTenantId)targets.value=s.borrowedSourceTenantId;
    updateRootDeskLineMode();form.hidden=false;
  }
  async function rootDeskLineRequest(event,write=false){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='frontdesk'||el('rootMerchantDeskLine').hidden)return;
    const form=el('rootMerchantDeskLineForm'),load=el('rootMerchantLoadDeskLine'),button=form.querySelector('button[type="submit"]');
    const status=el('rootMerchantSettingsStatus'),generation=rootBrowseGeneration,payload={business:rootMerchantSlug};
    if(write){
      if(!snapshot.deskLine||form.hidden)return;
      const f=form.elements,notificationSource=f.notificationSource.value;
      payload.expectedVersion=snapshot.deskLine.version;payload.requestId=crypto.randomUUID();
      payload.settings={enabled:f.enabled.checked,loginChannelId:f.loginChannelId.value,liffId:f.liffId.value,notificationSource};
      if(notificationSource==='custom'){
        payload.settings.messagingChannelId=f.messagingChannelId.value;
        payload.settings.sharedNotificationOnly=f.sharedNotificationOnly.checked;
        payload.channelAccessToken=f.channelAccessToken.value;
      }else if(notificationSource==='borrowed')payload.settings.sourceTenantId=f.sourceTenantId.value||null;
    }
    snapshot.busy=true;load.disabled=true;button.disabled=true;
    status.textContent=write?'正在驗證並儲存櫃檯 LINE 設定…':'正在讀取櫃檯 LINE 設定…';
    try{
      const data=await request('platform.root.merchant-entry.frontdesk-line.'+(write?'save':'get'),payload);
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      paintRootDeskLine(data,snapshot);
      if(write&&payload.expectedVersion===snapshot.version)snapshot.version=data.version;
      status.textContent=write?'已儲存此商家的設定。':'已載入櫃檯 LINE 設定。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.status===409){form.reset();form.hidden=true;snapshot.deskLine=null;}
      status.textContent=error?.uncertain?'尚未確認是否儲存成功，請重新載入櫃檯 LINE 設定。':error?.message||'櫃檯 LINE 設定未完成。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;load.disabled=false;button.disabled=false;}
    }
  }
  async function rootTechnicianLineRequest(event,write=false){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='admin'||el('rootMerchantTechnicianLine').hidden)return;
    const form=el('rootMerchantTechnicianLineForm'),load=el('rootMerchantLoadTechnicianLine'),button=form.querySelector('button[type="submit"]');
    const fields=['loginChannelId','liffId','messagingChannelId','oaId'];
    const status=el('rootMerchantSettingsStatus'),generation=rootBrowseGeneration,payload={business:rootMerchantSlug};
    if(write){
      if(!snapshot.technicianLine||form.hidden)return;
      payload.expectedVersion=snapshot.technicianLine.version;
      payload.settings={enabled:form.elements.enabled.checked,
        ...Object.fromEntries(fields.map(key=>[key,form.elements[key].value.trim()]))};
      payload.channelAccessToken=form.elements.channelAccessToken.value;
      const current=snapshot.technicianLine.technician;
      if(current.hasChannelAccessToken&&(['loginChannelId','messagingChannelId'].some(key=>current[key]!==payload.settings[key])||
       payload.channelAccessToken||current.oaId!==payload.settings.oaId)
       && !window.confirm('變更登入或通知身分後，既有技師可能需重新驗證與審核。確定儲存？'))return;
    }
    snapshot.busy=true;load.disabled=true;button.disabled=true;
    status.textContent=write?'正在驗證並儲存技師 LINE 設定…':'正在讀取技師 LINE 設定…';
    try{
      const data=await request('platform.root.merchant-entry.technician-line.'+(write?'save':'get'),payload);
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Number.isSafeInteger(data.version)||!data.technician)
        throw new Error('無法確認此商家的技師 LINE 設定。');
      snapshot.technicianLine=data;
      for(const key of fields)form.elements[key].value=data.technician[key]||'';
      form.elements.enabled.checked=data.technician.enabled===true;
      form.elements.channelAccessToken.value='';form.hidden=false;
      status.textContent=write?'已儲存此商家的設定。':'已載入技師 LINE 設定。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.status===409){form.reset();form.hidden=true;snapshot.technicianLine=null;}
      status.textContent=error?.uncertain?'尚未確認是否儲存成功，請重新載入技師 LINE 設定。':error?.message||'技師 LINE 設定未完成。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;load.disabled=false;button.disabled=false;}
    }
  }
  const rootTaipeiDateTime = value=>{
    if(!value)return '';
    const date=new Date(value);
    if(!Number.isFinite(date.getTime()))return '';
    const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    return fmt.format(date).replace(' ','T');
  };
  function paintRootTermsForm(snapshot){
    const selector=el('rootMerchantTermsSelect'),form=el('rootMerchantTermsForm');
    const row=snapshot?.terms?.find(x=>x.id===selector.value);
    form.reset();
    for(const key of ['version','title','summary','body'])form.elements[key].value=row?.[key]??'';
    form.elements.effectiveAt.value=rootTaipeiDateTime(row?.effectiveAt);
    form.elements.required.checked=row?.required??true;
    form.elements.reconsentExisting.checked=row?.reconsentExisting===true;
    for(const input of form.querySelectorAll('input,textarea'))input.disabled=Boolean(row&&row.status!=='draft');
    el('rootMerchantTermsSave').hidden=Boolean(row&&row.status!=='draft');
    el('rootMerchantTermsActivate').hidden=!(row?.status==='draft'&&row.required===true&&Date.parse(row.effectiveAt)<=Date.now());
    form.hidden=false;
  }
  async function rootTermsRequest(event,command='list'){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='admin'||el('rootMerchantTerms').hidden)return;
    const form=el('rootMerchantTermsForm'),select=el('rootMerchantTermsSelect'),load=el('rootMerchantLoadTerms');
    const save=el('rootMerchantTermsSave'),activate=el('rootMerchantTermsActivate'),status=el('rootMerchantSettingsStatus');
    const generation=rootBrowseGeneration,payload={business:rootMerchantSlug};
    if(command!=='list'){
      if(form.hidden)return;
      const row=snapshot.terms?.find(x=>x.id===select.value);
      if(row&&row.status!=='draft')return;
      Object.assign(payload,{requestId:crypto.randomUUID(),id:row?.id??null,expectedUpdatedAt:row?.updatedAt??null});
      if(command==='draft.save'){
        const f=form.elements,effective=f.effectiveAt.value;
        payload.terms={...Object.fromEntries(['version','title','summary','body'].map(key=>[key,f[key].value])),
          effectiveAt:row?.effectiveAt&&rootTaipeiDateTime(row.effectiveAt)===effective?row.effectiveAt:effective+'+08:00',
          required:f.required.checked,reconsentExisting:f.reconsentExisting.checked};
      }else if(!row||activate.hidden||!window.confirm('啟用已儲存的「'+row.title+'」並封存目前生效的條款？未儲存的編輯不會套用。'))return;
    }
    snapshot.busy=true;select.disabled=true;load.disabled=true;save.disabled=true;activate.disabled=true;
    status.textContent=command==='list'?'正在讀取會員條款…':'正在處理會員條款…';
    try{
      let id=select.value;
      if(command!=='list'){
        const saved=await request('platform.root.merchant-entry.membership-terms.'+command,payload);
        if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(saved?.business!==rootMerchantSlug||typeof saved.id!=='string')throw uncertainError();
        id=saved.id;
      }
      const data=await request('platform.root.merchant-entry.membership-terms.list',{business:rootMerchantSlug});
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.terms))throw new Error('無法確認目前的會員條款。');
      snapshot.terms=data.terms;
      select.replaceChildren();
      const empty=document.createElement('option');empty.value='';empty.textContent='新增條款草稿';select.append(empty);
      for(const t of data.terms){
        const item=document.createElement('option');
        item.value=t.id;item.textContent=t.version+'｜'+t.title+'（'+({draft:'草稿',active:'使用中',archived:'已封存'}[t.status]||'其他')+'）';
        select.append(item);
      }
      select.value=data.terms.some(x=>x.id===id)?id:'';
      el('rootMerchantTermsChoice').hidden=false;paintRootTermsForm(snapshot);
      status.textContent=command==='list'?'已載入會員條款。':'已儲存此商家的設定。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.status===409)form.hidden=true;
      status.textContent=error?.uncertain?'結果尚未確認，請重新載入會員條款。':error?.message||'會員條款操作未完成。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;select.disabled=false;load.disabled=false;save.disabled=false;activate.disabled=false;}
    }
  }
  const rootTierFields=[
    ['requiredServiceMinutes','升級所需服務分鐘',10000000],
    ['pointTicketsPerUse','每日最多使用集點卡票券數',50],
    ['eventTicketsPerDay','每日最多使用活動票券數',50],
    ['minOnlineBookingDays','至少提前預約天數（留空則沿用）',365],
    ['maxOnlineBookingDays','最多提前預約天數',365],
    ['activityBonusPercent','會員活動加成百分比',100],['activityBonusPoints','會員活動額外點數',50],
    ['friendBookingBonusPercent','回饋好友時數（%）',100],
    ['companionBookingBonusPercent','好友同行加贈時數（%）',100],
  ];
  function paintRootTiers(data,snapshot){
    if(data?.business!==rootMerchantSlug||!Array.isArray(data.tiers)||data.tiers.length!==4)
      throw new Error('無法取得完整的商家會員階級。');
    snapshot.tiers=data.tiers;
    const rows=el('rootMerchantTierRows');rows.replaceChildren();
    const labels={forest:'森林',midnight:'午夜',ocean:'海洋',sunset:'夕陽',lavender:'薰衣草',
      rose:'玫瑰',gold:'金色',platinum:'白金',mint:'薄荷',cherry:'櫻桃'};
    for(const t of data.tiers){
      const row=document.createElement('fieldset'),legend=document.createElement('legend');
      row.dataset.tierKey=t.tierKey;legend.textContent=t.tierLabel;row.append(legend);
      const styleLabel=document.createElement('label'),styles=document.createElement('select');
      styleLabel.textContent='卡面樣式';styles.name='styleKey';
      for(const [value,title] of Object.entries(labels)){
        const option=document.createElement('option');option.value=value;option.textContent=title;styles.append(option);
      }
      styles.value=t.styleKey;styleLabel.append(styles);row.append(styleLabel);
      for(const [key,title,max] of rootTierFields){
        const label=document.createElement('label'),input=document.createElement('input');
        label.textContent=title;input.type='number';input.name=key;input.min='0';input.max=String(max);input.step='1';
        const dailyCap=key==='pointTicketsPerUse'||key==='eventTicketsPerDay';
        input.required=key!=='minOnlineBookingDays'&&!dailyCap;
        if(dailyCap)input.placeholder='沿用商家上限';
        input.value=t[key]??(input.required?0:'');
        if(key==='requiredServiceMinutes'&&t.tierKey==='general')input.readOnly=true;
        label.append(input);row.append(label);
      }
      const label=document.createElement('label'),checked=document.createElement('input');
      checked.type='checkbox';checked.name='showMonthlyPrivileges';checked.checked=t.showMonthlyPrivileges===true;
      label.append(checked,document.createTextNode('顯示本月階級優惠'));row.append(label);rows.append(row);
    }
    el('rootMerchantTiersForm').hidden=false;
  }
  async function rootTiersRequest(event,write=false){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='admin'||el('rootMerchantTiers').hidden)return;
    const form=el('rootMerchantTiersForm'),load=el('rootMerchantLoadTiers'),button=form.querySelector('button[type="submit"]');
    const generation=rootBrowseGeneration,status=el('rootMerchantSettingsStatus'),payload={business:rootMerchantSlug};
    if(write){
      if(form.hidden||!snapshot.tiers)return;
      const rows=el('rootMerchantTierRows');
      payload.tiers=snapshot.tiers.map((t,index)=>{
        const row=rows.children[index],get=key=>row.querySelector('[name="'+key+'"]');
        return {tierKey:t.tierKey,expectedUpdatedAt:t.expectedUpdatedAt,styleKey:get('styleKey').value,
          ...Object.fromEntries(rootTierFields.map(([key])=>[key,get(key).value===''?null:get(key).valueAsNumber])),
          showMonthlyPrivileges:get('showMonthlyPrivileges').checked};
      });
    }
    snapshot.busy=true;load.disabled=true;button.disabled=true;
    status.textContent=write?'正在儲存會員階級…':'正在讀取會員階級…';
    try{
      const data=await request('platform.root.merchant-entry.membership-tiers.'+(write?'save':'get'),payload);
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      paintRootTiers(data,snapshot);
      status.textContent=write?'已儲存此商家的設定。':'已載入會員階級。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.status===409){form.hidden=true;snapshot.tiers=null;}
      status.textContent=error?.uncertain?'尚未確認是否儲存成功，請重新載入會員階級。':error?.message||'會員階級操作未完成。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;load.disabled=false;button.disabled=false;}
    }
  }
  async function rootTicketRuleRequest(event,write=false){
    event?.preventDefault();
    const snapshot=rootSettingsState;
    if(!snapshot||snapshot.busy||document.hidden||rootMerchantSurface!=='admin'||el('rootMerchantTicketRules').hidden)return;
    const form=el('rootMerchantTicketRuleForm'),load=el('rootMerchantLoadTicketRule'),select=el('rootMerchantTicketRule');
    const status=el('rootMerchantSettingsStatus'),button=form.querySelector('button[type="submit"]'),generation=rootBrowseGeneration;
    const rule=select.value,visibility=rule==='visibility',payload={business:rootMerchantSlug,rule};
    if(write){
      if(form.hidden||snapshot.ticketRule?.rule!==rule)return;
      payload.expectedUpdatedAt=snapshot.ticketRule.updatedAt;
      payload.value=visibility?form.elements.visibility.value:form.elements.limit.valueAsNumber;
    }
    snapshot.busy=true;load.disabled=true;select.disabled=true;button.disabled=true;
    status.textContent=write?'正在儲存票券規則…':'正在讀取票券規則…';
    try{
      const data=await request('platform.root.merchant-entry.ticket-rules.'+(write?'save':'get'),payload);
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||data.rule!==rule||typeof data.updatedAt!=='string')
        throw new Error('無法確認此商家的票券規則版本。');
      snapshot.ticketRule=data;
      el('rootMerchantTicketCountLabel').hidden=form.elements.limit.disabled=visibility;
      el('rootMerchantTicketVisibilityLabel').hidden=form.elements.visibility.disabled=!visibility;
      if(visibility)form.elements.visibility.value=data.value||'eligible_only';
      else form.elements.limit.value=data.value??0;
      form.hidden=false;
      status.textContent=write?'已儲存此商家的設定。':'已載入票券規則。';
    }catch(error){
      if(snapshot!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain||error?.status===409){form.hidden=true;snapshot.ticketRule=null;}
      status.textContent=error?.uncertain?'尚未確認是否儲存成功，請重新載入票券規則。':error?.message||'票券規則操作未完成。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;load.disabled=false;select.disabled=false;button.disabled=false;}
    }
  }
  function paintRootCatalog(catalog, preferredId='', preferredTypeId=''){
    const form=el('rootMerchantCatalogForm'),f=form.elements;
    const option=(value,name)=>{const o=document.createElement('option');o.value=value;o.textContent=name;return o;};
    f.serviceId.replaceChildren(option('','新增預約項目'),...catalog.services.map(item=>option(item.id,item.title+(item.active?'':'（停用）'))));
    f.typeId.replaceChildren(option('','選擇項目類型'),...catalog.types.map(item=>option(item.id,item.name)));
    f.serviceId.value=catalog.services.some(item=>item.id===preferredId)?preferredId:'';
    paintRootCatalogItem(catalog);
    const typeForm=el('rootMerchantBookingTypeForm'),type=typeForm.elements.typeId;
    type.replaceChildren(option('','新增項目類型'),...catalog.types.map(item=>option(item.id,item.name)));
    type.value=catalog.types.some(item=>item.id===preferredTypeId)?preferredTypeId:'';
    el('rootMerchantCatalogRewards').hidden=el('rootMerchantCatalogRewards').disabled=!catalog.canConfigureRewards;
    paintRootCatalogType(catalog);
    form.hidden=typeForm.hidden=false;
  }
  function paintRootCatalogType(catalog){
    const f=el('rootMerchantBookingTypeForm').elements,
      selected=catalog.types.find(item=>item.id===f.typeId.value);
    const option=(value,name)=>{const o=document.createElement('option');o.value=value;o.textContent=name;return o;};
    f.name.value=selected?.name??'';
    const cards=[...catalog.pointCards];
    if(selected?.pointCardId&&!cards.some(card=>card.id===selected.pointCardId)){
      cards.push({id:selected.pointCardId,title:'原設定的集點卡（目前無法使用）'});
    }
    f.pointCardId.replaceChildren(option('','不設定自動集點'),...cards.map(card=>option(card.id,card.title)));
    f.pointCardId.value=selected?.pointCardId??'';
    f.minutesPerPoint.value=selected?.minutesPerPoint??'';
  }
  function paintRootCatalogItem(catalog){
    const f=el('rootMerchantCatalogForm').elements;
    const item=catalog.services.find(item=>item.id===f.serviceId.value);
    for(const key of ['title','typeId','durationMinutes'])f[key].value=item?.[key]??'';
    f.active.checked=item?.active??true;
    f.requiresCompanionService.checked=item?.requiresCompanionService===true;
    f.femaleRequiresFemaleTechnician.checked=item?.femaleRequiresFemaleTechnician===true;
    f.initialPrice.value='';f.initialPrice.disabled=Boolean(item);
    el('rootMerchantInitialPrice').hidden=Boolean(item);
  }
  async function rootCatalogRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantCatalog').hidden)return;
    const form=el('rootMerchantCatalogForm'),typeForm=el('rootMerchantBookingTypeForm');
    const editingType=write==='type',activeForm=editingType?typeForm:form;
    const fields=form.querySelector('fieldset'),typeFields=typeForm.querySelector('fieldset'),f=activeForm.elements;
    const load=el('rootMerchantLoadCatalog'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=form.elements.serviceId.value,
      preferredType=typeForm.elements.typeId.value,saved=false;
    if(write){
      if(activeForm.hidden||!snap.catalog||document.hidden)return;
      if(editingType){
        const row=snap.catalog.types.find(item=>item.id===preferredType);
        if(preferredType&&!row)return;
        const pointCardId=snap.catalog.canConfigureRewards?(f.pointCardId.value||null):null;
        const minutesPerPoint=snap.catalog.canConfigureRewards&&f.minutesPerPoint.value?f.minutesPerPoint.valueAsNumber:null;
        if((pointCardId===null)!==(minutesPerPoint===null)){
          status.textContent='請一併填寫集點卡與每點分鐘數，或兩欄都留空。';return;
        }
        payload={...payload,typeId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,name:f.name.value,
          pointCardId,minutesPerPoint};
      }else{
        const row=snap.catalog.services.find(item=>item.id===preferred);
        if(preferred&&!row)return;
        const item={title:f.title.value.trim(),typeId:f.typeId.value,durationMinutes:f.durationMinutes.valueAsNumber,
          active:f.active.checked,requiresCompanionService:f.requiresCompanionService.checked,
          femaleRequiresFemaleTechnician:f.femaleRequiresFemaleTechnician.checked};
        if(!row)item.initialPrice=f.initialPrice.valueAsNumber;
        payload={...payload,serviceId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,item};
      }
      const key=JSON.stringify(payload);
      if(snap.catalogPending?.key!==key)snap.catalogPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.catalogPending.id;
    }
    snap.busy=true;typeFields.disabled=fields.disabled=load.disabled=true;
    try{
      if(write){
        const result=await request('platform.root.merchant-entry.'+(editingType?'booking-type':'booking-catalog')+'.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(result?.business!==rootMerchantSlug||typeof result.id!=='string')throw new Error('無法確認已儲存的項目，請重新載入。');
        if(editingType)preferredType=result.id;
        else preferred=result.id;
        saved=true;snap.catalogPending=null;
      }
      const data=await request('platform.root.merchant-entry.booking-catalog.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.services)||!Array.isArray(data.types)||!Array.isArray(data.pointCards))
        throw new Error('無法確認預約項目，請重新載入。');
      snap.catalog=data;paintRootCatalog(data,preferred,preferredType);setupRootOrdering(data,'booking-types');
      status.textContent=write?(editingType?'已儲存項目類型。':'已儲存預約項目。'):'已載入預約項目。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(saved||error?.status===409){form.hidden=typeForm.hidden=true;snap.catalog=null;snap.catalogPending=null;}
      status.textContent=saved?'已儲存預約項目，請重新載入清單。':
        error?.uncertain?'尚未確認儲存結果，請保留原資料並重按儲存。':error?.message||'無法更新預約項目。';
    }finally{
      if(snap===rootSettingsState){snap.busy=false;typeFields.disabled=fields.disabled=load.disabled=false;}
    }
  }
  function addRootReceiptLocation(value={},ticket=false){
    const rows=el(ticket==='fixed'?'rootMerchantFixedTicketLocationRows':ticket==='event'?'rootMerchantEventLocationRows':ticket?'rootMerchantPointTicketLocationRows':'rootMerchantReceiptLocationRows'),status=el('rootMerchantSettingsStatus');
    if(rows.childElementCount>=20){status.textContent='最多可設定 20 個地點。';return null;}
    const entry=document.createElement('fieldset'),legend=document.createElement('legend');
    legend.textContent='允許地點';entry.append(legend);
    for(const [key,labelText,min,max] of [
      ['name','地點名稱'],['latitude','緯度',-90,90],['longitude','經度',-180,180],['radiusMeters','允許半徑（公尺）',50,2000]
    ]){
      const label=document.createElement('label'),input=document.createElement('input');
      label.textContent=labelText;input.dataset.key=key;input.required=true;
      if(key==='name'){input.type='text';input.maxLength=100;}
      else{input.type='number';input.min=min;input.max=max;input.step=key==='radiusMeters'?'1':'any';}
      input.value=value[key]??'';label.append(input);entry.append(label);
    }
    const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='移除此地點';
    remove.addEventListener('click',()=>{entry.remove();el(ticket==='fixed'?'rootMerchantAddFixedTicketLocation':ticket==='event'?'rootMerchantAddEventLocation':ticket?'rootMerchantAddPointTicketLocation':'rootMerchantReceiptAddLocation').focus();});
    entry.append(remove);rows.append(entry);return entry;
  }
  async function rootReceiptPolicyRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantReceiptPolicy').hidden)return;
    const form=el('rootMerchantReceiptPolicyForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadReceiptPolicy'),status=el('rootMerchantSettingsStatus');
    const group=el('rootMerchantReceiptLocations'),rows=el('rootMerchantReceiptLocationRows');
    const payload={business:rootMerchantSlug};
    if(write){
      if(form.hidden||!snap.receiptPolicy||document.hidden)return;
      const settings={storeMinutes:f.storeMinutes.valueAsNumber};
      if(snap.receiptPolicy.canConfigureSnapshot===true){
        settings.snapshotRequired=f.snapshotRequired.checked;
        settings.locations=[...rows.children].map(row=>Object.fromEntries([...row.querySelectorAll('input[data-key]')]
           .map(input=>[input.dataset.key,input.type==='number'?input.valueAsNumber:input.value.trim()])));
        if(settings.snapshotRequired&&settings.locations.length===0){
          status.textContent='請先新增至少一個允許的快照地點。';el('rootMerchantReceiptAddLocation').focus();return;
        }
      }
      Object.assign(payload,{expectedUpdatedAt:snap.receiptPolicy.updatedAt,settings});
      const key=JSON.stringify(payload);
      if(snap.receiptPending?.key!==key)snap.receiptPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.receiptPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.booking-receipt-policy.'+(write?'save':'get'),payload);
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||typeof data.updatedAt!=='string')throw new Error('無法確認商家的最新設定。');
      if(write){
        snap.receiptPolicy={...snap.receiptPolicy,updatedAt:data.updatedAt};snap.receiptPending=null;
      }else{
        snap.receiptPolicy=data;
        f.storeMinutes.value=data.storeMinutes;
        group.hidden=group.disabled=data.canConfigureSnapshot!==true;
        f.snapshotRequired.checked=data.snapshotRequired===true;
        rows.replaceChildren();
        if(data.canConfigureSnapshot)for(const value of data.locations??[])addRootReceiptLocation(value);
        form.hidden=false;
      }
      status.textContent=write?'已儲存此商家的設定。':'已載入店內服務與快照設定。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.status===409){form.hidden=true;snap.receiptPolicy=null;snap.receiptPending=null;}
      status.textContent=error?.uncertain?'尚未確認儲存結果，請保留原資料並重按儲存。':error?.message||'操作未完成。';
    }finally{
      if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}
    }
  }
  const rootTaipeiDate=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
  function paintRootTechnicianVacationDays(snap){
    const form=el('rootMerchantTechnicianVacationForm'),rows=el('rootMerchantTechnicianVacationDays');
    const month=form.elements.month.value,today=rootTaipeiDate();
    rows.replaceChildren();
    if(!/^\d{4}-\d{2}$/.test(month)||!snap.technicianSchedule)return;
    const horizon=snap.technicianSchedule.vacationHorizon;
    const cutoff=/^\d{4}-\d{2}-\d{2}$/.test(horizon)?horizon:new Date(Date.parse(today+'T00:00:00Z')+730*86400000).toISOString().slice(0,10);
    form.elements.month.max=snap.technicianSchedule.vacations.reduce((end,v)=>v.endDate>end?v.endDate:end,cutoff).slice(0,7);
    const last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).getUTCDate();
    for(let day=1;day<=last;day++){
      const iso=month+'-'+String(day).padStart(2,'0');
      const wasOff=snap.technicianSchedule.vacations.some(v=>v.startDate<=iso && iso<=v.endDate);
      const off=snap.technicianVacationDraft.get(iso)??wasOff;
      const button=document.createElement('button');button.type='button';button.className='secondary';
      button.textContent=day;button.setAttribute('aria-label',iso+' 休假');button.setAttribute('aria-pressed',String(off));
      if(snap.technicianVacationDraft.has(iso))button.dataset.changed='true';
      button.disabled=iso<today||(!wasOff&&iso>cutoff);
      button.addEventListener('click',()=>{
        if(rootSettingsState!==snap||snap.busy)return;
        const next=!(snap.technicianVacationDraft.get(iso)??wasOff);
        if(next===wasOff){snap.technicianVacationDraft.delete(iso);delete button.dataset.changed;}
        else if(snap.technicianVacationDraft.size<62){snap.technicianVacationDraft.set(iso,next);button.dataset.changed='true';}
        else{el('rootMerchantSettingsStatus').textContent='一次最多儲存 62 個日期的變更。';return;}
        button.setAttribute('aria-pressed',String(next));
        updateRootTechnicianVacationDraft(snap);
      });
      rows.append(button);
    }
    updateRootTechnicianVacationDraft(snap);
  }
  function updateRootTechnicianVacationDraft(snap){
    const total=snap.technicianVacationDraft.size;
    el('rootMerchantTechnicianVacationDraft').textContent=total?'尚有 '+total+' 個日期待儲存。':'沒有未儲存的變更。';
    el('rootMerchantTechnicianVacationForm').querySelector('button[type=submit]').disabled=!total;
  }
  function rootBookingParameterControls(){
    const form=el('rootMerchantTechnicianParametersForm');
    const visible=!form.querySelector('[data-early]').hidden&&form.elements.allowEarly.checked;
    form.querySelector('[data-early-input]').hidden=!visible;
    form.elements.earlyBookingMinutes.disabled=!visible;
    const inherits=!form.querySelector('[data-inherited-buffer]').hidden&&form.elements.inheritBuffer.checked;
    form.elements.bookingBufferMinutes.disabled=inherits;
    if(inherits)form.elements.bookingBufferMinutes.value=rootSettingsState.technicianSchedule.schedule.bookingBufferMinutes;
  }
  async function rootTechnicianScheduleRequest(event,command){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantTechnicianSchedule').hidden)return;
    const form=el('rootMerchantTechnicianScheduleForm'),vacationForm=el('rootMerchantTechnicianVacationForm');
    const load=el('rootMerchantTechnicianScheduleList'),pick=el('rootMerchantTechnicianScheduleId');
    const parameters=el('rootMerchantTechnicianParametersForm'),grant=el('rootMerchantTemporaryEdit');
    const grantButton=el('rootMerchantGrantVacation');
    const status=el('rootMerchantSettingsStatus'),controls=[load,pick,form.querySelector('fieldset'),vacationForm.querySelector('fieldset'),parameters.querySelector('fieldset')];
    const payload={business:rootMerchantSlug};
    const read=command==='list'||command==='get';
    if(read && snap.technicianVacationDraft?.size && !window.confirm('這位技師仍有未儲存的排休變更，要捨棄嗎？')){
      if(snap.technicianSchedule)pick.value=snap.technicianSchedule.technicianId;
      return;
    }
    if(command!=='list'){
      if(!pick.value){
        form.hidden=vacationForm.hidden=parameters.hidden=grant.hidden=true;snap.technicianSchedule=null;snap.technicianVacationDraft=new Map();
        return;
      }
      payload.technicianId=pick.value;
    }
    if(!read){
      const data=snap.technicianSchedule;
      if(document.hidden||!data||data.technicianId!==pick.value)return;
      payload.expectedVersion=data.version;
      if(command==='schedule.save'){
        payload.workStartTime=form.elements.workStartTime.value;
        payload.workEndTime=form.elements.workEndTime.value;
      }else if(command==='parameters.save'){
        if(parameters.hidden||data.canEditParameters!==true||!parameters.reportValidity())return;
        payload.earlyBookingMinutes=parameters.elements.allowEarly.checked?parameters.elements.earlyBookingMinutes.valueAsNumber:0;
        if(data.inheritsBookingBuffer!==true||!parameters.elements.inheritBuffer.checked)
          payload.bookingBufferMinutes=parameters.elements.bookingBufferMinutes.valueAsNumber;
        payload.maxEndOverrunMinutes=parameters.elements.maxEndOverrunMinutes.valueAsNumber;
      }else if(command==='vacation.grant'){
        if(grant.hidden||data.canGrantTemporaryEdit!==true||data.temporaryEditOpen||!Number.isSafeInteger(data.temporaryEditVersion))return;
        payload.temporaryEditVersion=data.temporaryEditVersion;
      }else{
        const draft=[...snap.technicianVacationDraft];
        payload.addDates=draft.filter(([,off])=>off).map(([date])=>date);
        payload.removeDates=draft.filter(([,off])=>!off).map(([date])=>date);
        if(!draft.length)return;
      }
    }
    snap.busy=true;for(const control of controls)control.disabled=true;
    grantButton.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.technician-schedule.'+command,payload);
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug)throw new Error('無法確認此次商家的技師設定。');
      if(command==='list'){
        if(!Array.isArray(data.technicians))throw new Error('無法取得技師清單。');
        const option=(id,label)=>{const o=document.createElement('option');o.value=id;o.textContent=label;return o;};
        pick.replaceChildren(option('','選擇技師'),...data.technicians.map(t=>option(t.id,t.name+(t.active?'':'（停用）'))));
        el('rootMerchantTechnicianScheduleChoice').hidden=false;
        form.hidden=vacationForm.hidden=parameters.hidden=grant.hidden=true;snap.technicianSchedule=null;snap.technicianVacationDraft=new Map();
        status.textContent=data.technicians.length?'請選擇要設定的技師。':'這個商家還沒有技師。';
      }else{
        if(data.technicianId!==payload.technicianId||!data.schedule||!Array.isArray(data.vacations)||typeof data.version!=='string')
          throw new Error('無法取得技師的班表與休假。');
        snap.technicianSchedule=data;
        if(command==='get'||command==='vacation.save')snap.technicianVacationDraft=new Map();
        if(command==='get')vacationForm.elements.month.value=rootTaipeiDate().slice(0,7);
        if(command==='get'||command==='schedule.save'){
          form.elements.workStartTime.value=data.schedule.workStartTime||'';
          form.elements.workEndTime.value=data.schedule.workEndTime||'';
        }
        parameters.hidden=data.canEditParameters!==true||!Number.isInteger(data.schedule.earlyBookingMinutes);
        if(parameters.hidden)parameters.reset();
        else if(command==='get'||command==='parameters.save'){
          const minutes=data.schedule.earlyBookingMinutes;
          parameters.querySelector('[data-early]').hidden=!Number.isInteger(minutes)||minutes<0||minutes>180;
          parameters.elements.allowEarly.checked=minutes>0;
          parameters.elements.earlyBookingMinutes.value=minutes>0?String(minutes):'';
          const inherited=parameters.querySelector('[data-inherited-buffer]');
          inherited.hidden=data.inheritsBookingBuffer!==true;
          parameters.elements.inheritBuffer.checked=!inherited.hidden;
          inherited.querySelector('span').textContent=inherited.hidden?'':'沿用商家預約緩衝設定（目前 '+data.schedule.bookingBufferMinutes+' 分鐘）';
          rootBookingParameterControls();
          for(const key of ['bookingBufferMinutes','maxEndOverrunMinutes'])
            parameters.elements[key].value=data.schedule[key]??'';
        }
        grant.hidden=typeof data.canGrantTemporaryEdit!=='boolean';
        grantButton.textContent=data.temporaryEditOpen?'已開放臨時改假':'開放臨時改假';
        grant.querySelector('p').textContent=data.canGrantTemporaryEdit||data.temporaryEditOpen
          ?'限一次異動，成功儲存後收回。仍須符合原排休與預約限制。':'需先綁定已核准的技師帳號，才能開放臨時改假。';
        paintRootTechnicianVacationDays(snap);
        form.hidden=vacationForm.hidden=false;
        status.textContent=read?'已載入技師班表與休假。':'已儲存此商家的設定。';
      }
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(read||error?.uncertain||error?.code==='PLATFORM_CONFLICT'){
        if(read&&snap.technicianSchedule)pick.value=snap.technicianSchedule.technicianId;
        else if(!read){form.hidden=vacationForm.hidden=parameters.hidden=grant.hidden=true;snap.technicianSchedule=null;snap.technicianVacationDraft=new Map();pick.value='';}
      }
      status.textContent=error?.uncertain?'尚未確認儲存結果，請重新選擇技師載入現有班表。':error?.message||'無法更新技師班表。';
    }finally{
      if(snap===rootSettingsState){
        snap.busy=false;for(const control of controls)control.disabled=false;
        const current=snap.technicianSchedule;
        grantButton.disabled=!current?.canGrantTemporaryEdit||current.temporaryEditOpen||!Number.isSafeInteger(current.temporaryEditVersion);
      }
    }
  }
  const rootEditorOption=(value,name)=>{const o=document.createElement('option');o.value=value;o.textContent=name;return o;};
  const rootNoShowNumeric=['thresholdCount','lookbackDays','durationCount','graceMinutes'];
  function updateRootNoShowRequired(){
    const f=el('rootMerchantNoShowForm').elements;
    for(const key of [...rootNoShowNumeric,'durationUnit'])f[key].required=f.enabled.checked;
  }
  async function rootNoShowRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantNoShow').hidden)return;
    const form=el('rootMerchantNoShowForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadNoShow'),status=el('rootMerchantSettingsStatus'),payload={business:rootMerchantSlug};
    if(write){
      if(form.hidden||!snap.noShow||document.hidden)return;
      const policy={enabled:f.enabled.checked,durationUnit:f.durationUnit.value||null};
      for(const key of rootNoShowNumeric)policy[key]=f[key].value===''?null:f[key].valueAsNumber;
      Object.assign(payload,{version:snap.noShow.version,policy});
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.booking-no-show.'+(write?'save':'get'),payload);
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Number.isInteger(data.version))throw new Error('無法確認爽約限制版本。');
      snap.noShow=data;
      if(!write){
        const p=data.policy;
        if(!p)throw new Error('無法載入爽約政策。');
        f.enabled.checked=p.enabled===true;
        for(const key of [...rootNoShowNumeric,'durationUnit'])f[key].value=p[key]??'';
        updateRootNoShowRequired();form.hidden=false;
      }
      status.textContent=write?'已儲存爽約限制。':'已載入爽約限制。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.status===409||error?.uncertain){form.hidden=true;snap.noShow=null;}
      status.textContent=error?.uncertain?'尚未確認儲存結果，請重新載入爽約限制。':error?.message||'無法更新爽約限制。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  function renderRootBookingResourceSelection(snap,data){
    const form=el('rootMerchantBookingResourcesForm'),single=form.elements.primaryTechnicianId;
    const choices=el('rootMerchantActivityExclusiveChoices'),field=el('rootMerchantActivityExclusiveField');
    if(!Array.isArray(data.technicians))throw new Error('技師清單載入失敗。');
    const modern=Array.isArray(data.primaryTechnicianIds);
    el('rootMerchantLegacyPrimaryField').hidden=modern;single.disabled=modern;
    field.hidden=!modern;choices.replaceChildren();
    if(!modern){
      snap.resourcesSelection=null;
      single.replaceChildren(rootEditorOption('','不指定'),...data.technicians.map(t=>rootEditorOption(t.id,t.name)));
      if(data.technicians.some(t=>t.id===data.primaryTechnicianId))single.value=data.primaryTechnicianId;
      return;
    }
    const selected=data.primaryTechnicianIds;
    if(selected.length>500||selected.some(id=>typeof id!=='string'||!id)||new Set(selected).size!==selected.length)
      throw new Error('無法確認活動專屬技師設定。');
    snap.resourcesSelection=[...selected];
    const visible=new Map(data.technicians.map(t=>[t.id,{name:t.name,active:true}]));
    for(const id of selected)if(!visible.has(id))visible.set(id,{name:'原設定技師（目前不可預約）',active:false});
    function update(){
      const order=snap.resourcesSelection;
      el('rootMerchantActivityExclusiveSummary').textContent=order.length?'已選 '+order.length+' 位活動專屬技師':'未指定活動專屬技師';
      for(const label of choices.querySelectorAll('label')){
        const input=label.querySelector('input'),rank=label.querySelector('[data-root-exclusive-order]');
        const index=order.indexOf(input.value);
        label.classList.toggle('is-selected',index>=0);
        rank.textContent=index>=0?'排序 '+(index+1):'';
        if(!visible.get(input.value)?.active&&index<0)input.disabled=true;
      }
    }
    for(const [id,tech] of visible){
      const label=document.createElement('label'),input=document.createElement('input'),name=document.createElement('span'),rank=document.createElement('small');
      input.type='checkbox';input.value=id;input.dataset.rootExclusiveTechnician='';input.checked=selected.includes(id);
      name.textContent=tech.name;rank.dataset.rootExclusiveOrder='';
      input.onchange=()=>{
        if(snap!==rootSettingsState||snap.busy)return;
        if(input.checked&&!snap.resourcesSelection.includes(id))snap.resourcesSelection.push(id);
        else if(!input.checked)snap.resourcesSelection=snap.resourcesSelection.filter(value=>value!==id);
        update();
      };
      label.append(input,name,rank);choices.append(label);
    }
    if(!visible.size){const empty=document.createElement('p');empty.textContent='目前沒有可設定的技師。';choices.append(empty);}
    update();
  }
  async function rootBookingResourcesRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantBookingResources').hidden)return;
    const form=el('rootMerchantBookingResourcesForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadBookingResources'),status=el('rootMerchantSettingsStatus');
    const payload={business:rootMerchantSlug};
    const modern=Array.isArray(snap.resourcesSelection);
    if(write){
      if(form.hidden||!snap.resources||document.hidden)return;
      Object.assign(payload,{expectedUpdatedAt:snap.resources.updatedAt,maxPartySize:f.maxPartySize.valueAsNumber});
      if(modern)Object.assign(payload,{primaryTechnicianIds:[...snap.resourcesSelection]});
      else{
        const primaryTechnicianId=f.primaryTechnicianId.value||null,requirePrimaryTechnician=Boolean(primaryTechnicianId);
        Object.assign(payload,{primaryTechnicianId,requirePrimaryTechnician});
      }
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.booking-resources.'+(write?'save':'get'),payload);
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||typeof data.updatedAt!=='string')throw new Error('無法確認預約人數與活動專屬技師。');
      if(write){
        if(modern&&!Array.isArray(data.primaryTechnicianIds)){
          form.hidden=true;snap.resources=null;snap.resourcesSelection=null;
          throw new Error('尚未確認儲存結果，請重新載入設定。');
        }
        snap.resources={...snap.resources,...payload,...data};
        renderRootBookingResourceSelection(snap,snap.resources);
      }else{
        snap.resources=data;f.maxPartySize.value=data.maxPartySize;
        renderRootBookingResourceSelection(snap,data);form.hidden=false;
      }
      status.textContent=write?'已儲存此商家的設定。':'已載入預約人數與活動專屬技師。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.status===409||error?.uncertain){form.hidden=true;snap.resources=null;snap.resourcesSelection=null;}
      status.textContent=error?.uncertain?'尚未確認儲存結果，請重新載入設定。':error?.message||'無法更新預約人數與活動專屬技師。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  function updateRootPointTicketFields(){
    const f=el('rootMerchantPointTicketTemplatesForm').elements,
      locations=el('rootMerchantPointTicketLocations'),prizes=el('rootMerchantPointTicketPrizes');
    locations.hidden=locations.disabled=!f.requiresLocation.checked;
    prizes.hidden=prizes.disabled=f.ticketType.value!=='lottery';
  }
  function addRootPointTicketPrize(value={},event=false){
    const rows=el(event?'rootMerchantEventPrizeRows':'rootMerchantPointTicketPrizeRows'),status=el('rootMerchantSettingsStatus');
    if(rows.childElementCount>=100){status.textContent='最多可設定 100 個獎項。';return null;}
    const row=document.createElement('fieldset'),legend=document.createElement('legend');
    legend.textContent='獎項';row.append(legend);
    for(const [field,labelText,limit] of [['prizeTitle','獎項名稱',100],['prizeDescription','獎項說明',500],['winRate','機率（%）',0]]){
      const label=document.createElement('label'),input=document.createElement(field==='prizeDescription'?'textarea':'input');
      label.textContent=labelText;input.dataset.key=field;input.value=value[field]??'';
      input.required=field!=='prizeDescription';
      if(field==='winRate'){input.type='number';input.min='0';input.max='100';input.step='0.0001';}
      else input.maxLength=limit;
      label.append(input);row.append(label);
    }
    const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='移除此獎項';
    remove.addEventListener('click',()=>{row.remove();el(event?'rootMerchantAddEventPrize':'rootMerchantAddPointTicketPrize').focus();});
    row.append(remove);rows.append(row);return row;
  }
  function paintRootPointTicket(data){
    const f=el('rootMerchantPointTicketTemplatesForm').elements,t=data.templates.find(t=>t.id===f.ticketId.value);
    f.ticketType.replaceChildren(rootEditorOption('coupon','優惠券'));
    if(data.canUseLottery||t?.ticketType==='lottery')f.ticketType.append(rootEditorOption('lottery','抽獎券'));
    for(const key of ['title','ticketType','description','usageMethod','usageInstructions','status'])
      f[key].value=t?.[key]??({ticketType:'coupon',status:'draft'}[key]??'');
    f.requiresLocation.checked=t?.requiresLocation===true;
    el('rootMerchantPointTicketLocationRows').replaceChildren();
    for(const site of t?.redemptionLocations??[])addRootReceiptLocation(site,true);
    el('rootMerchantPointTicketPrizeRows').replaceChildren();
    for(const prize of t?.prizes??[])addRootPointTicketPrize(prize);
    updateRootPointTicketFields();
  }
  async function rootPointTicketRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantPointTicketTemplates').hidden)return;
    const form=el('rootMerchantPointTicketTemplatesForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadPointTicketTemplates'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.ticketId.value,saved=false;
    if(write){
      if(form.hidden||!snap.pointTicketTemplates||document.hidden)return;
      const row=snap.pointTicketTemplates.templates.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const ticket={requiresLocation:f.requiresLocation.checked};
      for(const key of ['title','ticketType','description','usageMethod','usageInstructions','status'])ticket[key]=f[key].value;
      const rows=id=>[...el(id).children].map(row=>Object.fromEntries([...row.querySelectorAll('[data-key]')]
        .map(input=>[input.dataset.key,input.type==='number'?input.valueAsNumber:input.value.trim()])));
      ticket.redemptionLocations=ticket.requiresLocation?rows('rootMerchantPointTicketLocationRows'):[];
      ticket.prizes=ticket.ticketType==='lottery'?rows('rootMerchantPointTicketPrizeRows'):[];
      if(ticket.requiresLocation&&!ticket.redemptionLocations.length){status.textContent='請新增至少一個核銷地點。';return;}
      if(ticket.ticketType==='lottery'&&(!ticket.prizes.length||Math.abs(ticket.prizes.reduce((sum,p)=>sum+p.winRate,0)-100)>0.001)){
        status.textContent='請確認抽獎券的獎項機率合計為 100%。';return;
      }
      payload={...payload,ticketId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,ticket};
      const key=JSON.stringify(payload);
      if(snap.pointTicketPending?.key!==key)snap.pointTicketPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.pointTicketPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.point-ticket-templates.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認票券範本是否儲存。');
        preferred=change.id;saved=true;snap.pointTicketPending=null;
      }
      const data=await request('platform.root.merchant-entry.point-ticket-templates.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.templates))throw new Error('無法確認票券範本。');
      f.ticketId.replaceChildren(rootEditorOption('','新增票券範本'),...data.templates.map(t=>rootEditorOption(t.id,t.title)));
      if(data.templates.some(t=>t.id===preferred))f.ticketId.value=preferred;
      snap.pointTicketTemplates=data;paintRootPointTicket(data);form.hidden=false;
      status.textContent=write?'已儲存票券範本。':'已載入票券範本。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||(error?.status===403&&error?.code!=='PLATFORM_LOTTERY_DISABLED')){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.pointTicketTemplates=null;snap.pointTicketPending=null;}
      status.textContent=saved?'已儲存，但需重新載入票券範本。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新票券範本。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  const rootOfferTiers={general:'銅級',silver:'銀級',gold:'金級',platinum:'白金級'};
  const rootOfferDefaults=()=>({allowedTierKeys:Object.keys(rootOfferTiers),visibilityPolicy:'eligible_only',
    requiredServiceIds:[],requiredServiceMatchMode:'any',requiredServiceGroups:[],
    minBookingAmountMode:'none',minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0});
  function setupRootOrdering(data,key){
    const isType=key==='booking-types',editor=el(isType?'rootMerchantBookingTypeOrdering':'rootMerchantPointCardOrdering');
    const rows=isType?data.types:data.cards;
    const list=editor.lastElementChild,current=rows.map(row=>({id:row.id,updatedAt:row.updatedAt,title:row.name??row.title}));
    const render=(focusId,focusDir)=>{
      list.replaceChildren();
      const order=document.createElement('ol');
      for(const [index,row] of current.entries()){
        const item=document.createElement('li'),title=document.createElement('span');title.textContent=row.title;item.append(title);
        for(const [offset,name] of [[-1,'向上移'],[1,'向下移']]){
          const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=name;
          button.setAttribute('aria-label',row.title+'：'+name);
          button.disabled=index+offset<0||index+offset>=current.length;
          button.addEventListener('click',()=>{
            if(rootSettingsState?.busy)return;
            const next=index+offset;
            [current[index],current[next]]=[current[next],current[index]];
            render(row.id,offset);
          });
          item.append(button);
          if(focusId===row.id&&focusDir===offset&&!button.disabled)queueMicrotask(()=>button.focus());
        }
        order.append(item);
      }
      const save=document.createElement('button');
      save.type='button';save.textContent=isType?'儲存項目類型排序':'儲存集點卡排序';
      save.addEventListener('click',()=>void saveRootOrdering(key,current));
      list.append(order,save);
    };
    editor.hidden=current.length<2;
    if(!editor.hidden)render();else list.replaceChildren();
  }
  async function saveRootOrdering(key,rows){
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||document.hidden)return;
    const isType=key==='booking-types',editor=el(isType?'rootMerchantBookingTypeOrdering':'rootMerchantPointCardOrdering');
    const status=el('rootMerchantSettingsStatus');
    snap.busy=true;let saved=false;
    const ownerControl=editor.querySelectorAll('button');
    const disabled=[...ownerControl].map(button=>button.disabled);
    for(const button of ownerControl)button.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.catalog-order.save',{business:rootMerchantSlug,catalog:key,
        order:rows.map(({id,updatedAt})=>({id,updatedAt}))});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||data.catalog!==key)throw new Error('無法確認排序結果。');
      saved=true;snap.busy=false;
      const previous=isType?snap.catalog:snap.pointCards;
      if(isType)await rootCatalogRequest({preventDefault(){}});
      else await rootPointCardsRequest({preventDefault(){}});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(previous===(isType?snap.catalog:snap.pointCards)){
        editor.hidden=true;editor.open=false;
        status.textContent='排序已儲存，但需重新載入清單。';
      }else status.textContent='已儲存排序。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.status===409||error?.uncertain){editor.hidden=true;editor.open=false;}
      status.textContent=error?.uncertain?'尚未確認排序結果，請重新載入。':error?.message||'無法儲存排序。';
    }finally{
      if(snap===rootSettingsState){snap.busy=false;ownerControl.forEach((button,index)=>{button.disabled=disabled[index];});}
    }
  }
  function rootOfferRulesEditor(container,data,original={}){
    const model={...rootOfferDefaults(),...original};
    container.replaceChildren();
    const addField=(parent,title,control)=>{const label=document.createElement('label');
      label.textContent=title;label.append(control);parent.append(label);return control;};
    const select=(options,value)=>{const item=document.createElement('select');
      item.append(...Object.entries(options).map(([v,t])=>rootEditorOption(v,t)));item.value=value;return item;};
    const number=(min,max,v)=>{const input=document.createElement('input');input.type='number';input.min=min;input.max=max;
      input.value=v;return input;};
    const group=(name)=>{const fieldset=document.createElement('fieldset'),legend=document.createElement('legend');
      legend.textContent=name;fieldset.append(legend);container.append(fieldset);return fieldset;};
    const tierFields=group('會員階級');
    const tierChecks=[];
    for(const [key,label] of Object.entries(rootOfferTiers)){
      const input=document.createElement('input');input.type='checkbox';input.value=key;input.checked=model.allowedTierKeys.includes(key);
      tierChecks.push(addField(tierFields,label,input));
    }
    const visibility=addField(tierFields,'階級顯示方式',select({eligible_only:'只顯示符合階級',higher_preview:'較高階級可預覽'},model.visibilityPolicy));
    tierFields.hidden=tierFields.disabled=!data.canConfigureTiers;

    const booking=group('適用預約條件');
    booking.hidden=booking.disabled=!data.canConfigureBooking;
    const mode=addField(booking,'預約項目條件',select({any:'任一指定項目',all:'全部指定項目',groups:'任一服務組合'},
        model.requiredServiceGroups.length?'groups':model.requiredServiceMatchMode));
    const single=rootPointServiceList(data,model.requiredServiceIds,'選擇適用預約項目，不選代表不限');
    const many=document.createElement('div'),manyRows=document.createElement('div'),add=document.createElement('button');
    add.type='button';add.className='secondary';add.textContent='新增適用服務組合';
    many.append(manyRows,add);
    const addGroup=(ids)=>{
      if(manyRows.childElementCount>=10)return;
      const row=document.createElement('div'),list=rootPointServiceList(data,ids,'選擇此組必備項目'),remove=document.createElement('button');
      remove.type='button';remove.className='secondary';remove.textContent='移除此組';
      remove.addEventListener('click',()=>{row.remove();add.focus();});row.append(list,remove);manyRows.append(row);
    };
    for(const ids of model.requiredServiceGroups)addGroup(ids);
    add.addEventListener('click',()=>addGroup([]));
    booking.append(single,many);
    const amountMode=addField(booking,'最低預約金額計算',select({none:'不限',total:'以預約總額計算',
      selected_services:'以指定項目計算'},model.minBookingAmountMode));
    const amount=addField(booking,'最低預約金額',number(1,10000000,model.minBookingAmount||''));
    const amountServices=rootPointServiceList(data,model.minBookingServiceIds,'選擇金額計算項目');booking.append(amountServices);
    const partyMode=addField(booking,'人數限制',select({none:'不限',minimum:'至少',exact:'剛好'},
      model.maxBookingPartySize?'exact':model.minBookingPartySize?'minimum':'none'));
    const party=addField(booking,'預約人數',number(1,20,model.minBookingPartySize||''));
    const switchFields=()=>{
      single.hidden=mode.value==='groups';many.hidden=!single.hidden;
      amount.parentElement.hidden=amount.disabled=amountMode.value==='none';amount.required=!amount.disabled;
      amountServices.hidden=amountMode.value!=='selected_services';
      party.parentElement.hidden=party.disabled=partyMode.value==='none';party.required=!party.disabled;
    };
    for(const input of [mode,amountMode,partyMode])input.addEventListener('change',switchFields);
    switchFields();
    return ()=>{
      const rules={...model},ids=scope=>[...scope.querySelectorAll('input:checked')].map(input=>input.value);
      if(data.canConfigureTiers){
        rules.allowedTierKeys=tierChecks.filter(t=>t.checked).map(t=>t.value);rules.visibilityPolicy=visibility.value;
        if(!rules.allowedTierKeys.length&&model.allowedTierKeys.length)throw new Error('請至少選擇一個會員階級。');
      }
      if(data.canConfigureBooking){
        const groups=mode.value==='groups'?Array.from(manyRows.children,ids):[];
        if(mode.value==='groups'&&(!groups.length||groups.some(items=>!items.length)))throw new Error('請為每組選擇至少一項服務。');
        Object.assign(rules,{requiredServiceIds:mode.value==='groups'?[]:ids(single),requiredServiceMatchMode:mode.value==='all'?'all':'any',
          requiredServiceGroups:groups,minBookingAmountMode:amountMode.value,
          minBookingAmount:amountMode.value==='none'?0:amount.valueAsNumber,
          minBookingServiceIds:amountMode.value==='selected_services'?ids(amountServices):[],
          minBookingPartySize:partyMode.value==='none'?0:party.valueAsNumber,maxBookingPartySize:partyMode.value==='exact'?party.valueAsNumber:0});
        if(amountMode.value==='selected_services'&&!rules.minBookingServiceIds.length)throw new Error('請選擇金額計算項目。');
      }
      return rules;
    };
  }
  const rootTaipeiPriceTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const rootPriceTimeText=value=>rootTaipeiPriceTime.format(new Date(value));
  function updateRootPriceFields(){
    const f=el('rootMerchantPricesForm').elements,show=f.mode.value==='scheduled';
    el('rootMerchantPriceScheduled').hidden=f.publishAt.disabled=!show;f.publishAt.required=show;
  }
  function rootSetPriceEditor(snap,publication){
    if(snap!==rootSettingsState||snap.busy&&publication)return;
    const form=el('rootMerchantPricesForm'),f=form.elements;
    snap.priceEdit=publication??null;
    f.amount.value=publication?.priceAmount??snap.currentPrice?.current.priceAmount??'';
    f.mode.value=publication?'scheduled':'immediate';f.mode.disabled=Boolean(publication);
    f.publishAt.value=publication?rootPriceTimeText(publication.publishAt).replace(' ','T'):'';
    el('rootMerchantPriceSubmit').textContent=publication?'儲存定時價格':'發布價格';
    el('rootMerchantResetPriceEdit').hidden=!publication;
    updateRootPriceFields();
  }
  function paintRootCurrentPrice(snap,data){
    snap.currentPrice=data;
    rootSetPriceEditor(snap);
    el('rootMerchantPriceCurrent').textContent='目前生效價格：'+new Intl.NumberFormat('zh-TW').format(data.current.priceAmount)+' 元';
    const list=el('rootMerchantPricePublications');list.replaceChildren();
    const caption=document.createElement('h4');caption.textContent='價格發布紀錄';list.append(caption);
    for(const item of data.publications){
      const row=document.createElement('article'),p=document.createElement('p');
      p.textContent=rootPriceTimeText(item.publishAt)+'｜'+item.priceAmount+' 元｜'+({scheduled:'待生效',published:'已生效',cancelled:'已取消'}[item.status]||'');
      row.append(p);
      if(item.status==='scheduled'){
        const edit=document.createElement('button'),cancel=document.createElement('button');
        edit.type=cancel.type='button';edit.className=cancel.className='secondary';
        edit.textContent='修改定時價格';cancel.textContent='取消定時價格';
        edit.addEventListener('click',()=>{rootSetPriceEditor(snap,item);el('rootMerchantPricesForm').elements.amount.focus();});
        cancel.addEventListener('click',event=>void rootPriceRequest(event,'cancel',item));
        row.append(edit,cancel);
      }
      list.append(row);
    }
    el('rootMerchantPricesForm').hidden=false;
  }
  async function rootPriceRequest(event,command,item=null){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantPrices').hidden)return;
    const form=el('rootMerchantPricesForm'),fields=form.querySelector('fieldset'),f=form.elements,
      load=el('rootMerchantLoadPrices'),picker=el('rootMerchantPriceService'),status=el('rootMerchantSettingsStatus');
    const read=command==='list'||command==='get';
    const payload={business:rootMerchantSlug};
    if(command!=='list'){
      if(!picker.value){form.hidden=true;el('rootMerchantPricePublications').replaceChildren();snap.currentPrice=null;return;}
      payload.serviceId=picker.value;
    }
    if(!read){
      if(form.hidden||document.hidden||snap.currentPrice?.serviceId!==picker.value)return;
      if(command==='publish'&&snap.priceEdit){command='reschedule';item=snap.priceEdit;}
      if(item)Object.assign(payload,{publicationId:item.id,expectedUpdatedAt:item.updatedAt});
      if(command!=='cancel')Object.assign(payload,{mode:f.mode.value,priceAmount:f.amount.valueAsNumber,
        expectedPriceVersion:snap.currentPrice.current.priceVersion,
        publishAt:f.mode.value==='scheduled'?f.publishAt.value+':00+08:00':null});
      if(!window.confirm(command==='cancel'?'取消這筆定時價格？':'發布這個預約項目的價格？'))return;
      const key=command+JSON.stringify(payload);
      if(snap.pricePending?.key!==key)snap.pricePending={key,id:crypto.randomUUID()};
      payload.requestId=snap.pricePending.id;
    }
    let saved=false;
    snap.busy=true;fields.disabled=load.disabled=picker.disabled=true;
    try{
      const data=await request('platform.root.merchant-entry.booking-prices.'+command,payload);
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug)throw new Error('無法確認指定商家的價格。');
      if(command==='list'){
        if(!Array.isArray(data.services))throw new Error('無法取得預約項目。');
        picker.replaceChildren(rootEditorOption('','選擇預約項目'),...data.services.map(t=>rootEditorOption(t.id,t.title)));
        el('rootMerchantPriceChoice').hidden=false;form.hidden=true;snap.currentPrice=null;
        el('rootMerchantPricePublications').replaceChildren();
        status.textContent='請選擇要檢視價格的項目。';return;
      }
      let catalog=data;
      if(!read){
        if(data.serviceId!==payload.serviceId)throw new Error('無法確認此次發布的項目。');
        snap.pricePending=null;saved=true;
        catalog=await request('platform.root.merchant-entry.booking-prices.get',{business:rootMerchantSlug,serviceId:payload.serviceId});
      }
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(catalog?.business!==rootMerchantSlug||catalog.serviceId!==payload.serviceId||!catalog.current?.priceVersion
        ||!Array.isArray(catalog.publications))throw new Error('無法確認最新價格。');
      paintRootCurrentPrice(snap,catalog);
      status.textContent=read?'已載入預約價格。':command==='cancel'?'已取消定時價格。':'已儲存預約價格。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.currentPrice=null;picker.value='';}
      status.textContent=saved?'已儲存，但需重新載入價格。':error?.uncertain?'尚未確認結果，請保留原資料並重試。':error?.message||'無法讀取或修改價格。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=picker.disabled=false;}}
  }
  function paintRootGrantMessage(data){
    const f=el('rootMerchantGrantMessagesForm').elements,row=data.presets.find(p=>p.id===f.presetId.value);
    f.title.value=row?.title??'';f.message.value=row?.message??'';
    f.status.value=row?.status??'active';f.sortOrder.value=row?.sortOrder??0;
  }
  async function rootGrantMessageRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantGrantMessages').hidden)return;
    const form=el('rootMerchantGrantMessagesForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadGrantMessages'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.presetId.value,saved=false;
    if(write){
      if(form.hidden||!snap.grantMessages||document.hidden)return;
      const row=snap.grantMessages.presets.find(p=>p.id===preferred);
      if(preferred&&!row)return;
      const preset={title:f.title.value,message:f.message.value,status:f.status.value,sortOrder:f.sortOrder.valueAsNumber};
      payload={...payload,presetId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,preset};
      const key=JSON.stringify(payload);
      if(snap.grantMessagesPending?.key!==key)snap.grantMessagesPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.grantMessagesPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.grant-message-presets.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認預設訊息是否儲存。');
        preferred=change.id;saved=true;snap.grantMessagesPending=null;
      }
      const data=await request('platform.root.merchant-entry.grant-message-presets.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.presets))throw new Error('無法確認預設訊息。');
      f.presetId.replaceChildren(rootEditorOption('','新增發放範本'),...data.presets.map(p=>rootEditorOption(p.id,p.title)));
      if(data.presets.some(p=>p.id===preferred))f.presetId.value=preferred;
      snap.grantMessages=data;paintRootGrantMessage(data);form.hidden=false;
      status.textContent=write?'已儲存發放預設訊息。':'已載入發放預設訊息。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.grantMessages=null;snap.grantMessagesPending=null;}
      status.textContent=saved?'已儲存，但需重新載入預設訊息。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新預設訊息。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  const rootFixedTicketText=['title','description','usageMethod','usageInstructions','status'];
  function updateRootFixedTicketFields(){
    const f=el('rootMerchantFixedTicketsForm').elements;
    const schedule=f.scheduleType.value,expiry=f.expiryMode.value;
    for(const [key,show] of Object.entries({scheduleMonth:schedule==='yearly',scheduleDay:['yearly','monthly'].includes(schedule),
      scheduleWeekday:schedule==='weekly',expiryDays:expiry==='days_after_issue',expiryDate:expiry==='fixed_date'})){
      f[key].parentElement.hidden=f[key].disabled=!show;f[key].required=show;
    }
    const places=el('rootMerchantFixedTicketLocations');places.hidden=places.disabled=!f.requiresLocation.checked;
  }
  function paintRootFixedTicket(snap){
    const f=el('rootMerchantFixedTicketsForm').elements,data=snap.fixedTickets,row=data.templates.find(r=>r.id===f.templateId.value);
    const schedules={birthday_month:'生日月',yearly:'每年',monthly:'每月',weekly:'每週'};
    const enabled=key=>!data.disabledTypes.includes(key==='birthday_month'?'birthday':'fixed');
    f.scheduleType.replaceChildren(...Object.entries(schedules).filter(([key])=>enabled(key)||key===row?.scheduleType)
      .map(([key,title])=>rootEditorOption(key,title+(enabled(key)?'':'（目前已停用）'))));
    for(const key of rootFixedTicketText)f[key].value=row?.definition[key]??(key==='status'?'draft':'');
    for(const key of ['scheduleMonth','scheduleDay','scheduleWeekday','expiryMode','expiryDate','expiryDays','quota','accent','notifyTime'])
      f[key].value=row?.[key]??({scheduleWeekday:1,expiryMode:'month_end',quota:0,accent:'#27665b'}[key]??'');
    f.scheduleType.value=row?.scheduleType??(enabled('monthly')?'monthly':enabled('birthday_month')?'birthday_month':'');
    f.calendarEnabled.checked=row?.calendarEnabled===true;f.notifyLine.checked=row?.notifyLine===true;
    f.requiresLocation.checked=row?.definition.requiresLocation===true;
    el('rootMerchantFixedTicketCalendar').hidden=f.calendarEnabled.disabled=!data.canConfigureCalendar;
    const tierFields=el('rootMerchantFixedTicketTiers'),tiers=tierFields.lastElementChild;
    tierFields.hidden=tierFields.disabled=!data.canConfigureTiers;
    tiers.replaceChildren();
    for(const [key,name] of Object.entries(rootOfferTiers)){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.value=key;input.checked=row?.allowedTierKeys?.includes(key)??true;
      label.append(input,document.createTextNode(name));tiers.append(label);
    }
    el('rootMerchantFixedTicketLocationRows').replaceChildren();
    for(const site of row?.definition.redemptionLocations??[])addRootReceiptLocation(site,'fixed');
    updateRootFixedTicketFields();
  }
  async function rootFixedTicketRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantFixedTickets').hidden)return;
    const form=el('rootMerchantFixedTicketsForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadFixedTickets'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.templateId.value,saved=false;
    if(write){
      if(form.hidden||!snap.fixedTickets||document.hidden)return;
      const row=snap.fixedTickets.templates.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const definition=Object.fromEntries(rootFixedTicketText.map(key=>[key,f[key].value.trim()]));
      definition.requiresLocation=f.requiresLocation.checked;
      definition.redemptionLocations=definition.requiresLocation?
        [...el('rootMerchantFixedTicketLocationRows').children].map(row=>Object.fromEntries([...row.querySelectorAll('[data-key]')]
          .map(input=>[input.dataset.key,input.type==='number'?input.valueAsNumber:input.value.trim()]))):[];
      if(definition.requiresLocation&&!definition.redemptionLocations.length){status.textContent='請新增至少一個核銷地點。';return;}
      if(!f.scheduleType.value){status.textContent='這個商家目前沒有可設定的固定票券週期。';return;}
      const allowedTierKeys=snap.fixedTickets.canConfigureTiers?
        [...el('rootMerchantFixedTicketTiers').querySelectorAll('input:checked')].map(i=>i.value):row?.allowedTierKeys??Object.keys(rootOfferTiers);
      if(!allowedTierKeys.length){status.textContent='請至少選擇一個會員階級。';return;}
      const n=key=>f[key].disabled?null:Number(f[key].value);
      const settings={definition,allowedTierKeys,scheduleType:f.scheduleType.value,expiryMode:f.expiryMode.value,
        scheduleMonth:n('scheduleMonth'),scheduleDay:n('scheduleDay'),scheduleWeekday:n('scheduleWeekday'),
        expiryDays:n('expiryDays'),expiryDate:f.expiryDate.disabled?null:f.expiryDate.value||null,
        accent:f.accent.value,quota:f.quota.valueAsNumber,notifyLine:f.notifyLine.checked,notifyTime:f.notifyTime.value||null,
        calendarEnabled:snap.fixedTickets.canConfigureCalendar?f.calendarEnabled.checked:row?.calendarEnabled===true};
      payload={...payload,templateId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,settings};
      const key=JSON.stringify(payload);
      if(snap.fixedTicketsPending?.key!==key)snap.fixedTicketsPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.fixedTicketsPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.fixed-tickets.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認固定票券是否儲存。');
        preferred=change.id;saved=true;snap.fixedTicketsPending=null;
      }
      const data=await request('platform.root.merchant-entry.fixed-tickets.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.templates)||!Array.isArray(data.disabledTypes))
        throw new Error('無法確認固定票券。');
      f.templateId.replaceChildren(rootEditorOption('','新增固定票券'),...data.templates.map(t=>rootEditorOption(t.id,t.definition.title)));
      if(data.templates.some(t=>t.id===preferred))f.templateId.value=preferred;
      snap.fixedTickets=data;paintRootFixedTicket(snap);form.hidden=false;
      status.textContent=write?'已儲存固定票券設定。':'已載入固定票券。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.fixedTickets=null;snap.fixedTicketsPending=null;}
      status.textContent=saved?'已儲存，但需重新載入固定票券。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新固定票券。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  const rootMemberActivityFields=['title','description','status','startsOn','endsOn','linkLabel','linkUrl'];
  function paintRootMemberActivity(snap){
    const f=el('rootMerchantMemberActivitiesForm').elements,data=snap.memberActivities;
    const activity=data.activities.find(item=>item.id===f.activityId.value);
    for(const key of rootMemberActivityFields)f[key].value=activity?.[key]??(key==='status'?'draft':'');
    snap.memberActivityOfferCollect=rootOfferRulesEditor(el('rootMerchantMemberActivityOfferRules'),data,activity?.rules);
  }
  async function rootMemberActivityRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantMemberActivities').hidden)return;
    const form=el('rootMerchantMemberActivitiesForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadMemberActivities'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.activityId.value,saved=false;
    if(write){
      if(form.hidden||!snap.memberActivities||document.hidden)return;
      const row=snap.memberActivities.activities.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const activity=Object.fromEntries(rootMemberActivityFields.map(key=>[key,f[key].value.trim()]));
      if(activity.linkUrl&&!/^https:\/\//i.test(activity.linkUrl)){status.textContent='活動網址必須以 https:// 開頭。';return;}
      if(activity.endsOn&&activity.endsOn<activity.startsOn){status.textContent='活動結束日期不能早於開始日期。';return;}
      try{activity.rules=snap.memberActivityOfferCollect();}catch(error){status.textContent=error.message;return;}
      payload={...payload,activityId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,activity};
      const key=JSON.stringify(payload);
      if(snap.memberActivityPending?.key!==key)snap.memberActivityPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.memberActivityPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.member-activities.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認會員活動是否儲存。');
        preferred=change.id;saved=true;snap.memberActivityPending=null;
      }
      const data=await request('platform.root.merchant-entry.member-activities.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.activities)||!Array.isArray(data.services))
        throw new Error('無法確認會員活動。');
      f.activityId.replaceChildren(rootEditorOption('','新增會員活動'),...data.activities.map(item=>rootEditorOption(item.id,item.title)));
      if(data.activities.some(item=>item.id===preferred))f.activityId.value=preferred;
      snap.memberActivities=data;paintRootMemberActivity(snap);form.hidden=false;
      status.textContent=write?'已儲存會員活動。':'已載入會員活動。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.memberActivities=null;snap.memberActivityPending=null;}
      status.textContent=saved?'已儲存，但需重新載入會員活動。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新會員活動。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  function updateRootEventFields(){
    const f=el('rootMerchantEventTicketsForm').elements,referral=f.ticketType.value==='referral',
      locations=el('rootMerchantEventLocations'),prizes=el('rootMerchantEventPrizes');
    el('rootMerchantEventTransferToggle').hidden=f.allowTransfer.disabled=!['coupon','lottery'].includes(f.ticketType.value);
    el('rootMerchantEventGeoToggle').hidden=f.requiresLocation.disabled=referral;
    locations.hidden=locations.disabled=referral||!f.requiresLocation.checked;
    prizes.hidden=prizes.disabled=f.ticketType.value!=='lottery';
    el('rootMerchantEventEnds').hidden=f.endsOn.disabled=f.validityMode.value==='relative';
    f.endsOn.required=f.validityMode.value==='both';
    el('rootMerchantEventDays').hidden=f.validityDays.disabled=f.validityMode.value==='fixed';
    f.validityDays.required=!f.validityDays.disabled;
  }
  function paintRootEventTicket(snap){
    const f=el('rootMerchantEventTicketsForm').elements,data=snap.eventTickets,t=data.tickets.find(item=>item.id===f.ticketId.value);
    const kinds={coupon:'優惠券',lottery:'抽獎券',referral:'好友邀請券',membership_join:'加入會員券'};
    f.ticketType.replaceChildren(...Object.entries(kinds).filter(([key])=>!data.disabledTypes.includes(key)||key===t?.definition.ticketType)
      .map(([key,label])=>rootEditorOption(key,label+(data.disabledTypes.includes(key)?'（目前已停用）':''))));
    for(const key of ['title','ticketType','description','usageMethod','usageInstructions','status'])
      f[key].value=t?.definition[key]??({ticketType:'coupon',status:'draft'}[key]??'');
    for(const key of ['startsOn','endsOn','validityMode','validityDays','quota','linkUrl','linkLabel'])
      f[key].value=t?.[key]??({validityMode:'fixed',quota:0}[key]??'');
    f.allowTransfer.checked=t?.definition.allowTransfer!==false;
    f.requiresLocation.checked=t?.definition.requiresLocation===true;
    el('rootMerchantEventLocationRows').replaceChildren();el('rootMerchantEventPrizeRows').replaceChildren();
    for(const site of t?.definition.redemptionLocations??[])addRootReceiptLocation(site,'event');
    for(const prize of t?.definition.prizes??[])addRootPointTicketPrize(prize,true);
    snap.eventOfferCollect=rootOfferRulesEditor(el('rootMerchantEventOfferRules'),data,t?.rules);
    updateRootEventFields();
  }
  async function rootEventTicketRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantEventTickets').hidden)return;
    const form=el('rootMerchantEventTicketsForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadEventTickets'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.ticketId.value,saved=false;
    if(write){
      if(form.hidden||!snap.eventTickets||document.hidden)return;
      const row=snap.eventTickets.tickets.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const definition={requiresLocation:f.ticketType.value!=='referral'&&f.requiresLocation.checked};
      if(!f.allowTransfer.disabled)definition.allowTransfer=f.allowTransfer.checked;
      for(const key of ['title','ticketType','description','usageMethod','usageInstructions','status'])definition[key]=f[key].value;
      const rows=id=>[...el(id).children].map(row=>Object.fromEntries([...row.querySelectorAll('[data-key]')]
        .map(input=>[input.dataset.key,input.type==='number'?input.valueAsNumber:input.value.trim()])));
      definition.redemptionLocations=definition.requiresLocation?rows('rootMerchantEventLocationRows'):[];
      definition.prizes=f.ticketType.value==='lottery'?rows('rootMerchantEventPrizeRows'):[];
      if(definition.requiresLocation&&!definition.redemptionLocations.length){status.textContent='請新增至少一個核銷地點。';return;}
      let rules;
      try{rules=snap.eventOfferCollect();}catch(error){status.textContent=error.message;return;}
      payload={...payload,ticketId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,event:{
        definition,rules,link:{url:f.linkUrl.value.trim(),label:f.linkLabel.value.trim(),expectedUrl:row?.linkUrl??'',expectedLabel:row?.linkLabel??''},
        startsOn:f.startsOn.value||null,endsOn:f.validityMode.value==='relative'?null:f.endsOn.value||null,
        validityMode:f.validityMode.value,validityDays:f.validityMode.value==='fixed'?null:f.validityDays.valueAsNumber,quota:f.quota.valueAsNumber}};
      const key=JSON.stringify(payload);
      if(snap.eventTicketPending?.key!==key)snap.eventTicketPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.eventTicketPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.event-tickets.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認活動票券是否儲存。');
        preferred=change.id;saved=true;snap.eventTicketPending=null;
      }
      const data=await request('platform.root.merchant-entry.event-tickets.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.tickets)||!Array.isArray(data.services)||!Array.isArray(data.disabledTypes))
        throw new Error('無法確認活動票券。');
      f.ticketId.replaceChildren(rootEditorOption('','新增活動票券'),...data.tickets.map(t=>rootEditorOption(t.id,t.definition.title)));
      if(data.tickets.some(t=>t.id===preferred))f.ticketId.value=preferred;
      snap.eventTickets=data;paintRootEventTicket(snap);form.hidden=false;
      status.textContent=write?'已儲存活動票券。':'已載入活動票券。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||['BUSINESS_FORBIDDEN','PLATFORM_ADMIN_REQUIRED'].includes(error?.code)){
        clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;
      }
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.eventTickets=null;snap.eventTicketPending=null;}
      status.textContent=saved?'已儲存，但需重新載入活動票券。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新活動票券。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  const rootPointStyles={citrus:'柑橘',coral:'珊瑚',lagoon:'青綠',skyline:'天空',violet:'紫羅蘭',berry:'莓果',
    cocoa:'可可',lime:'萊姆',denim:'靛藍',peach:'蜜桃'};
  function updateRootPointExpiry(){
    const f=el('rootMerchantPointCardsForm').elements,on=f.expiryMode.value==='date';
    el('rootMerchantPointCardsExpiry').hidden=f.expiresOn.disabled=!on;f.expiresOn.required=on;
  }
  function rootPointServiceList(data,selected=[],name='服務項目'){
    const list=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent=name;list.append(summary);
    for(const item of data.services){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.value=item.id;input.checked=selected.includes(item.id);
      label.append(input,document.createTextNode(item.title+(item.active?'':'（停用）')));list.append(label);
    }
    for(const id of selected.filter(id=>!data.services.some(item=>item.id===id))){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.value=id;input.checked=true;
      label.append(input,document.createTextNode('已不可選的原有項目（儲存前請取消）'));list.append(label);
    }
    return list;
  }
  function addRootPointReward(data,value={}){
    const rows=el('rootMerchantPointRewards'),status=el('rootMerchantSettingsStatus');
    if(rows.childElementCount>=100){status.textContent='每張集點卡最多設定 100 個兌換節點。';return null;}
    const row=document.createElement('fieldset'),legend=document.createElement('legend');
    legend.textContent='兌換節點';row.append(legend);
    const field=(name,control)=>{const label=document.createElement('label');label.textContent=name;label.append(control);row.append(label);};
    const threshold=document.createElement('input'),template=document.createElement('select'),mode=document.createElement('select');
    threshold.type='number';threshold.min='1';threshold.max='100';threshold.required=true;threshold.dataset.field='threshold';
    threshold.value=value.thresholdStamps??'';
    template.required=true;template.dataset.field='template';
    template.append(rootEditorOption('','選擇票券'),...data.templates.filter(t=>t.status==='active'||t.id===value.ticketTemplateId)
      .map(t=>rootEditorOption(t.id,t.title+(t.status==='active'?'':'（原有未啟用票券）'))));
    template.value=value.ticketTemplateId??'';
    mode.dataset.field='mode';mode.append(...Object.entries({any:'任一指定項目',all:'全部指定項目',groups:'任一服務組合'}).map(([v,t])=>rootEditorOption(v,t)));
    mode.value=value.requiredServiceGroups?.length?'groups':value.requiredServiceMatchMode==='all'?'all':'any';
    mode.disabled=!data.canConfigureBooking;
    field('集滿點數',threshold);field('兌換票券',template);field('預約條件方式',mode);
    mode.parentElement.hidden=!data.canConfigureBooking;
    row.previousBookingRules=data.canConfigureBooking?null:
      {requiredServiceMatchMode:value.requiredServiceMatchMode??'any',requiredServiceIds:value.requiredServiceIds??[],
        requiredServiceGroups:value.requiredServiceGroups??[]};
    const single=rootPointServiceList(data,value.requiredServiceIds,'選擇指定項目，不選代表不限');
    single.dataset.field='single';
    const groupFields=document.createElement('div');groupFields.dataset.field='groups';
    const groups=document.createElement('div'),addGroup=document.createElement('button');
    addGroup.type='button';addGroup.className='secondary';addGroup.textContent='新增一組服務項目';
    const addGroupFields=(ids=[])=>{
      if(groups.childElementCount>=10){status.textContent='每個節點最多 10 組。';return;}
      const group=document.createElement('div'),list=rootPointServiceList(data,ids,'選擇此組必備項目');
      const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='移除此組';
      remove.addEventListener('click',()=>{group.remove();addGroup.focus();});
      group.append(list,remove);groups.append(group);
    };
    for(const ids of value.requiredServiceGroups??[])addGroupFields(ids);
    addGroup.addEventListener('click',()=>addGroupFields());
    groupFields.append(groups,addGroup);
    const update=()=>{single.hidden=!data.canConfigureBooking||mode.value==='groups';
      groupFields.hidden=!data.canConfigureBooking||mode.value!=='groups';};mode.addEventListener('change',update);update();
    const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='移除此兌換節點';
    remove.addEventListener('click',()=>{row.remove();el('rootMerchantAddPointReward').focus();});
    row.append(single,groupFields,remove);rows.append(row);return row;
  }
  function paintRootPointCard(data){
    const f=el('rootMerchantPointCardsForm').elements,c=data.cards.find(card=>card.id===f.cardId.value);
    const keys=['title','status','accent','styleKey','expiryMode','expiresOn','usageMethod','usageInstructions','benefitDescription'];
    const defaults={status:'draft',accent:'#27665b',styleKey:'lagoon',expiryMode:'unlimited'};
    f.styleKey.replaceChildren(...Object.entries(rootPointStyles).map(([v,t])=>rootEditorOption(v,t)));
    for(const key of keys)f[key].value=c?.[key]??defaults[key]??'';
    updateRootPointExpiry();el('rootMerchantPointRewards').replaceChildren();
    for(const reward of c?.rewards??[])addRootPointReward(data,reward);
  }
  async function rootPointCardsRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantPointCards').hidden)return;
    const form=el('rootMerchantPointCardsForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadPointCards'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.cardId.value,saved=false;
    if(write){
      if(form.hidden||!snap.pointCards||document.hidden)return;
      const row=snap.pointCards.cards.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const card={};
      for(const key of ['title','status','accent','styleKey','expiryMode','expiresOn','usageMethod','usageInstructions','benefitDescription'])
        card[key]=key==='expiresOn'&&f.expiryMode.value==='unlimited'?'':f[key].value;
      const ids=scope=>[...scope.querySelectorAll('input:checked')].map(input=>input.value);
      card.rewards=[...el('rootMerchantPointRewards').children].map(row=>{
        const get=key=>row.querySelector('[data-field='+key+']');
        const group=get('mode').value==='groups';
        return {thresholdStamps:get('threshold').valueAsNumber,ticketTemplateId:get('template').value,
          ...(row.previousBookingRules??{requiredServiceMatchMode:get('mode').value==='all'?'all':'any',
            requiredServiceIds:group?[]:ids(get('single')),
            requiredServiceGroups:group?[...get('groups').firstElementChild.children].map(ids):[]})};
      });
      if([...el('rootMerchantPointRewards').children].some((row,i)=>row.querySelector('[data-field=mode]').value==='groups'
        &&(!card.rewards[i].requiredServiceGroups.length||card.rewards[i].requiredServiceGroups.some(ids=>!ids.length)))){
        status.textContent='每個服務組合都需要選擇至少一個項目。';return;
      }
      payload={...payload,cardId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,card};
      const key=JSON.stringify(payload);
      if(snap.pointCardsPending?.key!==key)snap.pointCardsPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.pointCardsPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.point-cards.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認集點卡儲存結果。');
        preferred=change.id;saved=true;snap.pointCardsPending=null;
      }
      const data=await request('platform.root.merchant-entry.point-cards.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.cards)||!Array.isArray(data.services)||!Array.isArray(data.templates))
        throw new Error('無法確認集點卡設定。');
      f.cardId.replaceChildren(rootEditorOption('','新增集點卡'),...data.cards.map(c=>rootEditorOption(c.id,c.title)));
      if(data.cards.some(c=>c.id===preferred))f.cardId.value=preferred;
      snap.pointCards=data;paintRootPointCard(data);form.hidden=false;setupRootOrdering(data,'point-cards');
      status.textContent=write?'已儲存集點卡設定。':'已載入集點卡設定。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(saved||error?.code==='PLATFORM_CONFLICT'){form.hidden=true;snap.pointCards=null;snap.pointCardsPending=null;}
      status.textContent=saved?'已儲存，但需重新載入集點卡設定。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新集點卡。';
    }finally{if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}}
  }
  function paintRootTechnicianProfile(data){
    const f=el('rootMerchantTechnicianRosterForm').elements,id=f.technicianId.value;
    const row=data.technicians.find(item=>item.id===id);
    f.name.value=row?.name??'';
    f.gender.value=['male','female'].includes(row?.gender)?row.gender:'';
    f.active.checked=row?.active??false;
    const services=el('rootMerchantTechnicianRosterServices');
    services.replaceChildren();
    if(!data.services.length)services.textContent='目前沒有已啟用的服務項目。可先新增停用的技師，待有項目後再啟用。';
    for(const item of data.services){
      const control=document.createElement('input'),label=document.createElement('label');
      control.type='checkbox';control.name='serviceIds';control.value=item.id;
      control.checked=row?.allowedServiceIds?.includes(item.id)===true;
      label.append(control,document.createTextNode(item.title));services.append(label);
    }
    if(row?.allowedServiceIds?.some(id=>!data.services.some(s=>s.id===id))){
      const note=document.createElement('p');
      note.textContent='部分原有項目已停用。儲存時只保留目前啟用且勾選的項目。';services.append(note);
    }
  }
  async function rootTechnicianRosterRequest(event,write=false){
    event.preventDefault();
    const snap=rootSettingsState,generation=rootBrowseGeneration;
    if(!snap||snap.busy||rootMerchantSurface!=='admin'||el('rootMerchantTechnicianRoster').hidden)return;
    const form=el('rootMerchantTechnicianRosterForm'),fields=form.querySelector('fieldset'),f=form.elements;
    const load=el('rootMerchantLoadTechnicianRoster'),status=el('rootMerchantSettingsStatus');
    let payload={business:rootMerchantSlug},preferred=f.technicianId.value,saved=false;
    if(write){
      if(form.hidden||!snap.roster||document.hidden)return;
      const row=snap.roster.technicians.find(item=>item.id===preferred);
      if(preferred&&!row)return;
      const serviceIds=[...form.querySelectorAll('[name=serviceIds]:checked')].map(input=>input.value).sort();
      if(f.active.checked&&!serviceIds.length){status.textContent='啟用技師前請選擇至少一個可服務項目。';return;}
      payload={...payload,technicianId:row?.id??null,expectedUpdatedAt:row?.updatedAt??null,
        profile:{name:f.name.value.trim(),gender:f.gender.value,...(row?{sortOrder:row.sortOrder}:{}),active:f.active.checked,serviceIds}};
      const key=JSON.stringify(payload);
      if(snap.rosterPending?.key!==key)snap.rosterPending={key,id:crypto.randomUUID()};
      payload.requestId=snap.rosterPending.id;
    }
    snap.busy=true;fields.disabled=load.disabled=true;
    try{
      if(write){
        const change=await request('platform.root.merchant-entry.technician-roster.save',payload);
        if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
        if(change?.business!==rootMerchantSlug||typeof change.id!=='string')throw new Error('無法確認儲存結果，請重新載入。');
        preferred=change.id;saved=true;snap.rosterPending=null;
      }
      const data=await request('platform.root.merchant-entry.technician-roster.get',{business:rootMerchantSlug});
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(data?.business!==rootMerchantSlug||!Array.isArray(data.technicians)||!Array.isArray(data.services))
        throw new Error('無法確認技師資料，請重新載入。');
      const option=(value,name)=>{const o=document.createElement('option');o.value=value;o.textContent=name;return o;};
      f.technicianId.replaceChildren(option('','新增技師'),...data.technicians.map(t=>option(t.id,t.name+(t.active?'':'（停用）'))));
      if(data.technicians.some(t=>t.id===preferred))f.technicianId.value=preferred;
      snap.roster=data;paintRootTechnicianProfile(data);form.hidden=false;
      status.textContent=write?'已儲存技師資料。':'已載入技師資料。';
    }catch(error){
      if(snap!==rootSettingsState||generation!==rootBrowseGeneration)return;
      if(error?.status===401||error?.status===403){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(saved||error?.code==='PLATFORM_CONFLICT'||error?.code==='INVALID_TECHNICIAN_SERVICES'){
        form.hidden=true;snap.roster=null;snap.rosterPending=null;
      }
      status.textContent=saved?'已儲存，但需重新載入技師資料。':
        error?.uncertain?'尚未確認結果，請保留原資料並重按儲存。':error?.message||'無法更新技師。';
    }finally{
      if(snap===rootSettingsState){snap.busy=false;fields.disabled=load.disabled=false;}
    }
  }
  function paintRootMerchantSettings(data){
    rootSettingsState={version:data.settingsVersion,leaveVersion:data.technicianLeave?.version,pending:null,busy:false};
    if(data.canEditDisplay===true && data.surface==='admin'){
      const target=el('rootMerchantDisplayForm'),visibility=el('rootMerchantVersionVisibility');
      target.elements.pageTitle.value=data.title||'';
      for(const feature of rootDisplaySurfaces){
        if(data.features?.[feature]!==true)continue;
        const label=document.createElement('label'),control=document.createElement('input');
        control.type='checkbox';control.name='versionVisibility';control.value=feature;
        control.checked=data.versionVisibility?.[feature]!==false;
        label.append(control,document.createTextNode(permissionLabel(feature,feature)));visibility.append(label);
      }
      visibility.hidden=!visibility.querySelector('input');
      target.hidden=false;
      const features=el('rootMerchantLineFeature');
      for(const feature of rootDisplaySurfaces.filter(key=>data.features?.[key]===true)){
        const option=document.createElement('option');
        option.value=feature;option.textContent=permissionLabel(feature,feature);features.append(option);
      }
      el('rootMerchantModuleLine').hidden=features.options.length===0;
      el('rootMerchantTerms').hidden=data.features?.membership!==true;
      el('rootMerchantTiers').hidden=data.canEditTiers!==true;
      const rules=el('rootMerchantTicketRule');
      for(const [value,text,allowed] of [
        ['pointcard-limit','集點卡票券每日使用上限',data.features?.points===true],
        ['event-ticket-limit','活動票券每日使用上限',data.features?.events===true],
        ['visibility','票券階級顯示方式',data.features?.points===true&&data.features?.events===true&&data.canEditTiers===true],
      ]){
        if(!allowed)continue;
        const option=document.createElement('option');option.value=value;option.textContent=text;rules.append(option);
      }
      el('rootMerchantTicketRules').hidden=rules.options.length===0;
      el('rootMerchantPointTicketTemplates').hidden=el('rootMerchantPointCards').hidden=data.features?.points!==true;
      el('rootMerchantFixedTickets').hidden=el('rootMerchantEventTickets').hidden=data.features?.events!==true;
      el('rootMerchantMemberActivities').hidden=data.features?.calendar!==true;
      el('rootMerchantGrantMessages').hidden=data.features?.membership!==true;
      el('rootMerchantNoShow').hidden=el('rootMerchantBookingResources').hidden=data.features?.booking!==true;
      el('rootMerchantPrices').hidden=data.features?.booking!==true||state.config?.pricePublishing!==true;
      el('rootMerchantReceiptPolicy').hidden=el('rootMerchantCatalog').hidden=el('rootMerchantBookingMessages').hidden=el('rootMerchantBookingCommon').hidden=data.features?.booking!==true;
    }
    if(data.surface==='admin'&&Number.isSafeInteger(data.technicianLeave?.version)&&data.technicianLeave?.policy){
      const target=el('rootMerchantTechnicianLeaveForm'),p=data.technicianLeave.policy;
      el('rootMerchantTechnicianRoster').hidden=el('rootMerchantTechnicianSchedule').hidden=el('rootMerchantTechnicianLine').hidden=false;
      target.elements.leaveEnabled.checked=p.enabled===true;
      target.elements.restrictWindows.checked=p.restrictWindows===true;
      target.elements.maxMonths.value=p.maxMonths??'';
      for(const value of p.windows||[])addRootLeaveRow('window',value);
      rootSettingsState.supportsShiftQuotas=Array.isArray(data.technicianLeave.shifts)||Array.isArray(p.shiftQuotas);
      rootSettingsState.shifts=Array.isArray(data.technicianLeave.shifts)?data.technicianLeave.shifts:[];
      rootSettingsState.legacyQuotas=p.quotas||[];
      rootLeaveSummary(p);
      el('rootLeaveLegacy').hidden=!rootSettingsState.legacyQuotas.length;
      el('rootLeaveLegacy').textContent=el('rootLeaveLegacy').hidden?'':'原有限制（保留） '+rootSettingsState.legacyQuotas
        .map(q=>(q.date||'每日')+' '+shiftLabel(q)+' 最多 '+q.maxPeople+' 人').join('；');
      el('rootLeaveAddQuota').disabled=!rootSettingsState.shifts.length;
      el('rootLeaveNoShift').hidden=Boolean(rootSettingsState.shifts.length);
      el('rootLeaveNoShift').textContent=Array.isArray(data.technicianLeave.shifts)?'請先為技師儲存上班時段。':'暫時無法確認班別，請重新載入。';
      for(const value of p.shiftQuotas||[])addRootLeaveRow('quota',value);
      target.hidden=false;
    }
    if(data.canEditFrontdeskDisplay===true && data.surface==='frontdesk'){
      el('rootMerchantFrontdeskShare').hidden=false;
      el('rootMerchantDeskLine').hidden=false;
      const target=el('rootMerchantFrontdeskForm'),cadence=el('rootMerchantCadence');
      const defaults={startStep:10,durationMin:10,durationMax:1430,durationStep:10};
      target.elements.pageTitle.value=data.pageTitle||'';
      target.elements.editCadence.checked=Boolean(data.conflictCadence);
      for(const field of rootCadenceFields)target.elements[field].value=data.conflictCadence?.[field]??defaults[field];
      cadence.hidden=cadence.disabled=!target.elements.editCadence.checked;
      target.hidden=false;
      const rejection=el('rootMerchantRejectionForm'),policy=data.rejectionSettings;
      if(policy){
        rejection.elements.newTitle.value=policy.dropdownTitle||'';
        rejection.elements.modTitle.value=policy.modification?.dropdownTitle||'';
        for(const reason of policy.reasons||[])addRootRejectionReason('new',reason);
        for(const reason of policy.modification?.reasons||[])addRootRejectionReason('modification',reason);
        rejection.hidden=false;
      }
    }
  }
  async function saveRootMerchantSettings(event,surface){
    event.preventDefault();
    const form=event.currentTarget,snapshot=rootSettingsState;
    const isLeave=surface==='leave',isRejection=surface==='rejection',isMessages=surface==='booking-messages',isCommon=surface==='booking-common',dateVersion=isMessages||isCommon;
    if(!snapshot||snapshot.busy||form.hidden||document.hidden||(isLeave||dateVersion?'admin':isRejection?'frontdesk':surface)!==rootMerchantSurface)return;
    const feedback=el('rootMerchantSettingsStatus'),retry=el('rootMerchantSettingsReload');
    const action='platform.root.merchant-entry.'+(dateVersion?surface+'.save':isLeave?'technician-leave.save':surface==='admin'?'title.save':'frontdesk-preferences.save');
    const versionField=isCommon?'commonUpdatedAt':isMessages?'messagesUpdatedAt':isLeave?'leaveVersion':'version';
    const base={business:rootMerchantSlug,...(dateVersion?{expectedUpdatedAt:snapshot[versionField]}:{expectedVersion:snapshot[versionField]})};
    if(surface==='admin'){
      base.title=form.elements.pageTitle.value;
      const toggles=[...form.querySelectorAll('input[name="versionVisibility"]')];
      if(toggles.length)base.versionVisibility=Object.fromEntries(toggles.map(x=>[x.value,x.checked]));
    }else if(isCommon){
      base.settings=Object.fromEntries(rootBookingCommonFields.map(key=>{
        const input=form.elements[key];
        return [key,input.type==='checkbox'?input.checked:input.type==='number'?input.valueAsNumber:input.value];
      }));
      if(base.settings.maxAdvanceDays>0&&base.settings.maxAdvanceDays<base.settings.minAdvanceDays){
        feedback.textContent='最遠可預約天數不可少於須提前的天數。';form.elements.maxAdvanceDays.focus();return;
      }
    }else if(isMessages){
      base.messages=Object.fromEntries(rootBookingMessageFields.map(key=>[key,form.elements[key].value]));
    }else if(isRejection){
      const reasons=id=>[...el(id).children].map(row=>({id:row.dataset.reasonId,enabled:true,
        ...Object.fromEntries([...row.querySelectorAll('[data-key]')].map(x=>[x.dataset.key,x.type==='checkbox'?x.checked:x.value]))}));
      base.preferences={rejectionSettings:{dropdownTitle:form.elements.newTitle.value,reasons:reasons('rootFrontdeskNewReasons'),
        modification:{dropdownTitle:form.elements.modTitle.value,reasons:reasons('rootFrontdeskModificationReasons')}}};
    }else if(isLeave){
      const rows=id=>[...el(id).children].map(row=>Object.fromEntries([...row.querySelectorAll('input')]
        .map(x=>[x.dataset.key,x.value])));
      const windows=rows('rootLeaveWindows');
      const shifts=[...el('rootLeaveQuotas').querySelectorAll('select')];
      if(new Set(shifts.map(item=>item.value)).size!==shifts.length){
        feedback.textContent='同一班別只能設定一次。';return;
      }
      const shiftQuotas=shifts.map(select=>{
        const [startTime,endTime]=select.value.split('|');
        return {startTime,endTime,maxPeople:select.closest('fieldset').querySelector('input').valueAsNumber};
      });
      if(windows.some(x=>x.opensAt>=x.closesAt)){
        feedback.textContent='請確認排休設定的開始與截止時間。';return;
      }
      base.policy={enabled:form.elements.leaveEnabled.checked,restrictWindows:form.elements.restrictWindows.checked,
        maxMonths:form.elements.maxMonths.value===''?null:form.elements.maxMonths.valueAsNumber,windows,
        quotas:snapshot.legacyQuotas};
      if(snapshot.supportsShiftQuotas)base.policy.shiftQuotas=shiftQuotas;
    }else{
      base.preferences={pageTitle:form.elements.pageTitle.value};
      if(form.elements.editCadence.checked){
        const cadence=Object.fromEntries(rootCadenceFields.map(x=>[x,form.elements[x].valueAsNumber]));
        if(cadence.durationMin>cadence.durationMax){feedback.textContent='最長服務時長不可小於最短服務時長。';form.elements.durationMax.focus();return;}
        base.preferences.conflictCadence=cadence;
      }
    }
    const signature=JSON.stringify({action,base});
    if(snapshot.pending&&snapshot.pending.signature!==signature){
      feedback.textContent='上一次儲存可能已成功，請重新載入後再修改。';retry.hidden=false;return;
    }
    const generation=rootBrowseGeneration;
    const requestId=snapshot.pending?.requestId||crypto.randomUUID();
    const button=form.querySelector('button[type="submit"]');
    snapshot.busy=true;button.disabled=true;retry.hidden=true;feedback.textContent='正在儲存此商家的設定…';
    try{
      const result=await request(action,{...base,requestId});
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      if(result?.business!==rootMerchantSlug||(dateVersion?typeof result.updatedAt!=='string':
        !Number.isSafeInteger(result.version)||result.version<=snapshot[versionField]))throw uncertainError();
      snapshot[versionField]=dateVersion?result.updatedAt:result.version;snapshot.pending=null;
      if(isLeave)rootLeaveSummary(result.policy||base.policy);
      feedback.textContent='已儲存此商家的設定。';
    }catch(error){
      if(generation!==rootBrowseGeneration||snapshot!==rootSettingsState)return;
      if(error?.status===403||error?.status===401){clearRootMerchantEntry();el('platformStatus').textContent='無法再存取此商家的設定。';return;}
      if(error?.uncertain===true)snapshot.pending={signature,requestId};
      if(error?.code==='PLATFORM_CONFLICT'||snapshot.pending)retry.hidden=false;
      feedback.textContent=error?.message||'無法儲存，請重試。';
    }finally{
      if(snapshot===rootSettingsState){snapshot.busy=false;button.disabled=false;}
    }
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
      const data=await request('platform.root.merchant-entry.settings.get',{business:rootMerchantSlug,surface});
      if(version!==rootBrowseGeneration||!rootBrowseReady||document.hidden)return;
      if(data?.readOnly!==false||!Number.isSafeInteger(data.settingsVersion)||data.business!==rootMerchantSlug||data.surface!==surface||typeof data.name!=='string')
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
      other.textContent=surface==='frontdesk'?'管理商家':'櫃檯設定';
      paintRootMerchantSettings(data);
      el('rootMerchantEntry').hidden=false;
      el('platformStatus').textContent='已確認總管理員設定權限。';
    }catch(error){
      if(version!==rootBrowseGeneration)return;
      el('platformStatus').textContent=error?.message||'無法載入商家檢視。請從總管理端重開。';
    }
  }
  if(rootMerchantSurface!==null){
    el('rootMerchantDisplayForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'admin'));
    el('rootMerchantFrontdeskForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'frontdesk'));
    el('rootMerchantLoadTicketRule')?.addEventListener('click',event=>void rootTicketRuleRequest(event));
    el('rootMerchantTicketRuleForm')?.addEventListener('submit',event=>void rootTicketRuleRequest(event,true));
    el('rootMerchantTicketRule')?.addEventListener('change',()=>{
      el('rootMerchantTicketRuleForm').hidden=true;
      if(rootSettingsState)rootSettingsState.ticketRule=null;
    });
    el('rootMerchantLoadTiers')?.addEventListener('click',event=>void rootTiersRequest(event));
    el('rootMerchantTiersForm')?.addEventListener('submit',event=>void rootTiersRequest(event,true));
    el('rootMerchantLoadTerms')?.addEventListener('click',event=>void rootTermsRequest(event));
    el('rootMerchantTermsSelect')?.addEventListener('change',()=>{if(rootSettingsState?.terms)paintRootTermsForm(rootSettingsState);});
    el('rootMerchantTermsForm')?.addEventListener('submit',event=>void rootTermsRequest(event,'draft.save'));
    el('rootMerchantTermsActivate')?.addEventListener('click',event=>void rootTermsRequest(event,'activate'));
    el('rootMerchantLoadModuleLine')?.addEventListener('click',event=>void rootModuleLineRequest(event));
    el('rootMerchantLineFeature')?.addEventListener('change',()=>clearRootModuleLine(rootSettingsState));
    el('rootMerchantModuleLoginForm')?.addEventListener('submit',event=>void rootModuleLineRequest(event,'login'));
    el('rootMerchantModuleNotifyForm')?.addEventListener('submit',event=>void rootModuleLineRequest(event,'notify'));
    el('rootMerchantModuleNotifyForm')?.elements.mode.addEventListener('change',updateRootNotifyMode);
    el('rootMerchantLoadDeskLine')?.addEventListener('click',event=>void rootDeskLineRequest(event));
    el('rootMerchantDeskLineForm')?.addEventListener('submit',event=>void rootDeskLineRequest(event,true));
    el('rootMerchantDeskLineForm')?.elements.notificationSource.addEventListener('change',updateRootDeskLineMode);
    el('rootMerchantLoadFrontdeskShare')?.addEventListener('click',event=>void rootFrontdeskShareRequest(event));
    el('rootMerchantFrontdeskShareForm')?.addEventListener('submit',event=>void rootFrontdeskShareRequest(event,true));
    el('rootMerchantFrontdeskShareForm')?.elements.enabled.addEventListener('change',event=>{
      el('rootMerchantFrontdeskShareForm').elements.displayName.required=event.currentTarget.checked;
    });
    el('rootMerchantRejectionForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'rejection'));
    el('rootAddNewRejectionReason')?.addEventListener('click',()=>addRootRejectionReason('new')?.querySelector('input')?.focus());
    el('rootAddModificationRejectionReason')?.addEventListener('click',()=>addRootRejectionReason('modification')?.querySelector('input')?.focus());
    el('rootMerchantLoadBookingMessages')?.addEventListener('click',()=>void loadRootMerchantBookingSettings());
    el('rootMerchantLoadReceiptPolicy')?.addEventListener('click',event=>void rootReceiptPolicyRequest(event));
    el('rootMerchantReceiptPolicyForm')?.addEventListener('submit',event=>void rootReceiptPolicyRequest(event,true));
    el('rootMerchantReceiptAddLocation')?.addEventListener('click',()=>addRootReceiptLocation()?.querySelector('input')?.focus());
    el('rootMerchantLoadCatalog')?.addEventListener('click',event=>void rootCatalogRequest(event));
    el('rootMerchantCatalogForm')?.addEventListener('submit',event=>void rootCatalogRequest(event,true));
    el('rootMerchantBookingTypeForm')?.addEventListener('submit',event=>void rootCatalogRequest(event,'type'));
    el('rootMerchantBookingTypeForm')?.elements.typeId.addEventListener('change',()=>{
      if(rootSettingsState?.catalog)paintRootCatalogType(rootSettingsState.catalog);
    });

    el('rootMerchantCatalogForm')?.elements.serviceId.addEventListener('change',()=>{
      if(rootSettingsState?.catalog)paintRootCatalogItem(rootSettingsState.catalog);
    });
    el('rootMerchantLoadBookingCommon')?.addEventListener('click',()=>void loadRootMerchantBookingSettings(true));
    el('rootMerchantBookingCommonForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'booking-common'));
    el('rootMerchantBookingMessagesForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'booking-messages'));
    el('rootMerchantLoadPrices')?.addEventListener('click',event=>void rootPriceRequest(event,'list'));
    el('rootMerchantPriceService')?.addEventListener('change',event=>void rootPriceRequest(event,'get'));
    el('rootMerchantPricesForm')?.addEventListener('submit',event=>void rootPriceRequest(event,'publish'));
    el('rootMerchantPricesForm')?.elements.mode.addEventListener('change',updateRootPriceFields);
    el('rootMerchantResetPriceEdit')?.addEventListener('click',()=>{if(rootSettingsState&&!rootSettingsState.busy)rootSetPriceEditor(rootSettingsState);});
    el('rootMerchantLoadGrantMessages')?.addEventListener('click',event=>void rootGrantMessageRequest(event));
    el('rootMerchantGrantMessagesForm')?.addEventListener('submit',event=>void rootGrantMessageRequest(event,true));
    el('rootMerchantGrantMessagesForm')?.elements.presetId.addEventListener('change',()=>{
      if(rootSettingsState?.grantMessages)paintRootGrantMessage(rootSettingsState.grantMessages);
    });
    el('rootMerchantLoadFixedTickets')?.addEventListener('click',event=>void rootFixedTicketRequest(event));
    el('rootMerchantFixedTicketsForm')?.addEventListener('submit',event=>void rootFixedTicketRequest(event,true));
    el('rootMerchantFixedTicketsForm')?.elements.templateId.addEventListener('change',()=>{
      if(rootSettingsState?.fixedTickets)paintRootFixedTicket(rootSettingsState);
    });
    for(const key of ['scheduleType','expiryMode','requiresLocation'])
      el('rootMerchantFixedTicketsForm')?.elements[key].addEventListener('change',updateRootFixedTicketFields);
    el('rootMerchantAddFixedTicketLocation')?.addEventListener('click',()=>addRootReceiptLocation({},'fixed')?.querySelector('input')?.focus());
    el('rootMerchantLoadMemberActivities')?.addEventListener('click',event=>void rootMemberActivityRequest(event));
    el('rootMerchantMemberActivitiesForm')?.addEventListener('submit',event=>void rootMemberActivityRequest(event,true));
    el('rootMerchantMemberActivitiesForm')?.elements.activityId.addEventListener('change',()=>{
      if(rootSettingsState?.memberActivities)paintRootMemberActivity(rootSettingsState);
    });
    el('rootMerchantLoadEventTickets')?.addEventListener('click',event=>void rootEventTicketRequest(event));
    el('rootMerchantEventTicketsForm')?.addEventListener('submit',event=>void rootEventTicketRequest(event,true));
    el('rootMerchantEventTicketsForm')?.elements.ticketId.addEventListener('change',()=>{
      if(rootSettingsState?.eventTickets)paintRootEventTicket(rootSettingsState);
    });
    for(const key of ['ticketType','validityMode','requiresLocation'])
      el('rootMerchantEventTicketsForm')?.elements[key].addEventListener('change',updateRootEventFields);
    el('rootMerchantAddEventLocation')?.addEventListener('click',()=>addRootReceiptLocation({},'event')?.querySelector('input')?.focus());
    el('rootMerchantAddEventPrize')?.addEventListener('click',()=>addRootPointTicketPrize({},true)?.querySelector('input')?.focus());
    el('rootMerchantLoadPointTicketTemplates')?.addEventListener('click',event=>void rootPointTicketRequest(event));
    el('rootMerchantPointTicketTemplatesForm')?.addEventListener('submit',event=>void rootPointTicketRequest(event,true));
    el('rootMerchantPointTicketTemplatesForm')?.elements.ticketId.addEventListener('change',()=>{
      if(rootSettingsState?.pointTicketTemplates)paintRootPointTicket(rootSettingsState.pointTicketTemplates);
    });
    el('rootMerchantPointTicketTemplatesForm')?.elements.ticketType.addEventListener('change',updateRootPointTicketFields);
    el('rootMerchantPointTicketTemplatesForm')?.elements.requiresLocation.addEventListener('change',updateRootPointTicketFields);
    el('rootMerchantAddPointTicketLocation')?.addEventListener('click',()=>addRootReceiptLocation({},true)?.querySelector('input')?.focus());
    el('rootMerchantAddPointTicketPrize')?.addEventListener('click',()=>addRootPointTicketPrize()?.querySelector('input')?.focus());
    el('rootMerchantLoadNoShow')?.addEventListener('click',event=>void rootNoShowRequest(event));
    el('rootMerchantNoShowForm')?.addEventListener('submit',event=>void rootNoShowRequest(event,true));
    el('rootMerchantNoShowForm')?.elements.enabled.addEventListener('change',updateRootNoShowRequired);
    el('rootMerchantLoadBookingResources')?.addEventListener('click',event=>void rootBookingResourcesRequest(event));
    el('rootMerchantBookingResourcesForm')?.addEventListener('submit',event=>void rootBookingResourcesRequest(event,true));
    el('rootMerchantLoadPointCards')?.addEventListener('click',event=>void rootPointCardsRequest(event));
    el('rootMerchantPointCardsForm')?.addEventListener('submit',event=>void rootPointCardsRequest(event,true));
    el('rootMerchantPointCardsForm')?.elements.cardId.addEventListener('change',()=>{
      if(rootSettingsState?.pointCards)paintRootPointCard(rootSettingsState.pointCards);
    });
    el('rootMerchantPointCardsForm')?.elements.expiryMode.addEventListener('change',updateRootPointExpiry);
    el('rootMerchantAddPointReward')?.addEventListener('click',()=>{
      if(rootSettingsState?.pointCards)addRootPointReward(rootSettingsState.pointCards)?.querySelector('input')?.focus();
    });
    el('rootMerchantLoadTechnicianRoster')?.addEventListener('click',event=>void rootTechnicianRosterRequest(event));
    el('rootMerchantTechnicianRosterForm')?.addEventListener('submit',event=>void rootTechnicianRosterRequest(event,true));
    el('rootMerchantTechnicianRosterForm')?.elements.technicianId.addEventListener('change',()=>{
      if(rootSettingsState?.roster)paintRootTechnicianProfile(rootSettingsState.roster);
    });
    el('rootMerchantTechnicianScheduleList')?.addEventListener('click',event=>void rootTechnicianScheduleRequest(event,'list'));
    el('rootMerchantTechnicianScheduleId')?.addEventListener('change',event=>void rootTechnicianScheduleRequest(event,'get'));
    el('rootMerchantTechnicianScheduleForm')?.addEventListener('submit',event=>void rootTechnicianScheduleRequest(event,'schedule.save'));
    el('rootMerchantTechnicianParametersForm')?.elements.allowEarly.addEventListener('change',rootBookingParameterControls);
    el('rootMerchantTechnicianParametersForm')?.elements.inheritBuffer.addEventListener('change',rootBookingParameterControls);
    el('rootMerchantTechnicianParametersForm')?.addEventListener('submit',event=>void rootTechnicianScheduleRequest(event,'parameters.save'));
    el('rootMerchantGrantVacation')?.addEventListener('click',event=>void rootTechnicianScheduleRequest(event,'vacation.grant'));
    el('rootMerchantTechnicianVacationForm')?.addEventListener('submit',event=>void rootTechnicianScheduleRequest(event,'vacation.save'));
    el('rootMerchantTechnicianVacationForm')?.elements.month.addEventListener('change',()=>{
      if(rootSettingsState?.technicianSchedule)paintRootTechnicianVacationDays(rootSettingsState);
    });
    el('rootMerchantLoadTechnicianLine')?.addEventListener('click',event=>void rootTechnicianLineRequest(event));
    el('rootMerchantTechnicianLineForm')?.addEventListener('submit',event=>void rootTechnicianLineRequest(event,true));
    el('rootMerchantTechnicianLeaveForm')?.addEventListener('submit',event=>void saveRootMerchantSettings(event,'leave'));
    el('rootMerchantTechnicianLeaveForm')?.addEventListener('input',rootLeaveDraft);
    for(const [id,kind] of [['rootLeaveAddWindow','window'],['rootLeaveAddQuota','quota']]){
      el(id)?.addEventListener('click',()=>{
        const row=addRootLeaveRow(kind);
        if(row){rootLeaveDraft();row.querySelector('input,select')?.focus();}
        else if(kind==='quota')el('rootLeaveDraft').textContent='目前沒有其他可新增的班別。';
      });
    }
    el('rootMerchantFrontdeskForm')?.elements.editCadence.addEventListener('change',event=>{
      const cadence=el('rootMerchantCadence');
      cadence.hidden=cadence.disabled=!event.currentTarget.checked;
    });
    el('rootMerchantSettingsReload')?.addEventListener('click',()=>void openRootMerchantEntry());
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
  // The root console has no idle policy. Both entry points must freshly
  // verify credentials on restore. The merchant idle lock owns an expired
  // session's navigation, including any pending offline return.
  let cachedReturn=false;
  function restoreWorkspace(){
    if(!cachedReturn||document.hidden||navigator.onLine===false)return;
    cachedReturn=false;
    if(merchantEntry&&document.body.hasAttribute('data-member-idle-locked'))return;
    adminIdleScope?.stop();adminIdleScope=null;
    void start();
  }
  window.addEventListener('pageshow',event=>{
    if(!event.persisted)return;
    showLoginGate('正在重新確認 LINE 身分…');
    cachedReturn=true;
    restoreWorkspace();
  });
  function message(text) { el('tenantFormStatus').textContent=text; }
  function uncertainError() { return Object.assign(new Error('儲存結果尚未確認。請重試同一操作，避免重複建立。'),{uncertain:true}); }
  // Only user-initiated mutations use blocking Loading; rootSync, account
  // status and merchant discovery polling must remain non-blocking.
  async function request(action, payload = {}, scopeCurrent = null) {
    const staleScope=()=>Object.assign(Error('商家已切換。'),{code:'STALE_MERCHANT_SCOPE'});
    if(scopeCurrent&&!scopeCurrent())throw staleScope();
    // Keep the transport independently testable; do not rely on a module
    // global or a DOM while gateway/auth failure tests execute in isolation.
    const foregroundWrites = new Set([
      'platform.qualification.review','platform.qualification.remove','platform.qualification.submit',
      'platform.merchant.review','platform.merchant.submit','platform.merchant-application.remove','platform.root.merchant-application.remove',
      'platform.root.merchant.remove','platform.root.merchant-operator.purge','platform.root.merchant-settings.save',
      'platform.root.merchant-name.save','platform.merchant-name.save',
      'platform.tenant.resume','platform.tenant.suspend',
      'platform.tenant.expiry.save','platform.tenant.save',
      'platform.tenant.features.save','platform.application.approve',
      'platform.root.portal-idle.save',
      'platform.application.submit','platform.line.save',
      'platform.root.merchant-entry.title.save','platform.root.merchant-entry.frontdesk-preferences.save','platform.root.merchant-entry.technician-leave.save',
      'platform.root.merchant-entry.booking-messages.save','platform.root.merchant-entry.booking-common.save',
      'platform.root.merchant-entry.booking-catalog.save','platform.root.merchant-entry.booking-type.save',
      'platform.root.merchant-entry.booking-receipt-policy.save',
      'platform.root.merchant-entry.booking-no-show.save',
      'platform.root.merchant-entry.booking-prices.publish','platform.root.merchant-entry.booking-prices.reschedule','platform.root.merchant-entry.booking-prices.cancel',
      'platform.root.merchant-entry.grant-message-presets.save',
      'platform.root.merchant-entry.catalog-order.save',
      'platform.root.merchant-entry.fixed-tickets.save',
      'platform.root.merchant-entry.member-activities.save',
      'platform.root.merchant-entry.event-tickets.save',
      'platform.root.merchant-entry.point-ticket-templates.save',
      'platform.root.merchant-entry.booking-resources.save',
      'platform.root.merchant-entry.point-cards.save',
      'platform.root.merchant-entry.technician-roster.save',
      'platform.root.merchant-entry.technician-schedule.schedule.save','platform.root.merchant-entry.technician-schedule.vacation.save',
      'platform.root.merchant-entry.technician-schedule.parameters.save','platform.root.merchant-entry.technician-schedule.vacation.grant',
      'platform.root.merchant-entry.frontdesk-share.save','platform.root.merchant-entry.module-line.save',
      'platform.root.merchant-entry.module-notification.save','platform.root.merchant-entry.frontdesk-line.save',
      'platform.root.merchant-entry.technician-line.save','platform.root.merchant-entry.membership-terms.draft.save',
      'platform.root.merchant-entry.membership-terms.activate','platform.root.merchant-entry.membership-tiers.save','platform.root.merchant-entry.ticket-rules.save',
      'platform.title.save','platform.root.admin-login.save','platform.notifications.save',
      'platform.notifications.test',
    ]);
    const finishFeedback = foregroundWrites.has(action) && typeof window !== 'undefined'
      ? window.AsyncActionFeedback?.begin('正在儲存管理設定，請稍候…') : null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),20000);
    try {
      const url = new URL(state.config.supabaseFunctionUrl);
      url.pathname = url.pathname.replace(/\/api\/?$/, '/platform-api');
      if (!url.pathname.endsWith('/platform-api')) throw new Error('總管理端服務入口設定不正確，請檢查平台設定。');
      const requestCredential=state.idToken;
      const idleTarget=merchantEntry?(payload.business||selectedBusiness):null;
      const portalIdle=merchantEntry&&idleTarget?(payload.portalIdle||window.MemberSurfaceIdle?.activeAdminMarker?.(idleTarget)):undefined;
      let response;
      try { response=await fetch(url.href,{method:'POST',headers:{'Content-Type':'application/json',apikey:state.config.supabasePublishableKey},body:JSON.stringify({action,idToken:state.idToken,...payload,...(portalIdle?{portalIdle}:{})}),signal:controller.signal}); }
      catch { throw uncertainError(); }
      let body;
      try { body=await response.json(); } catch { throw uncertainError(); }
      if(scopeCurrent&&!scopeCurrent())throw staleScope();
      if(portalIdle&&requestCredential!==state.idToken)throw Object.assign(Error('登入工作階段已結束。'),{code:'PORTAL_IDLE_EXPIRED'});
      if (!response.ok || !body.ok) {
        if(merchantEntry&&body.error?.code?.startsWith('PORTAL_IDLE_')){adminIdleScope?.invalidate();showLoginGate('登入工作階段已閒置逾時。');if(adminIdleScope)adminIdleScope.lock();else if(idleTarget)adminIdleScope=window.MemberSurfaceIdle?.lockAdminScope({...state.config,business:idleTarget});throw Object.assign(Error(body.error.message||'登入工作階段已結束。'),{code:body.error.code});}
        // An Edge gateway failure during a review may occur after the server
        // committed the mutation. Keep the same requestId for an explicit retry;
        // never silently issue a second review with a new requestId.
        if (response.status>=500 && (
          ['platform.qualification.review','platform.qualification.remove','platform.merchant.review',
            'platform.merchant-application.remove','platform.root.merchant-application.remove'].includes(action)
          || ['PLATFORM_DATABASE_UNAVAILABLE','PLATFORM_UNAVAILABLE'].includes(body.error?.code)
        )) throw uncertainError();
        if(response.status===403 && body.error?.code==='PLATFORM_ADMIN_REQUIRED'&&!merchantEntry)showAuthorizationDenied();
        if(response.status===403 && body.error?.code==='PLATFORM_ROOT_REQUIRED'
           && !merchantEntry && action.startsWith('platform.root.frontdesk-shared.')) {
          rootRevision++;
          syncSharedFrontdeskCapability(false);
        }
        const missingApplication=response.status===404&&body.error?.code==='PLATFORM_APPLICATION_NOT_FOUND'
          &&['platform.merchant.submit','platform.merchant-application.remove'].includes(action);
        if(isV2()&&merchantEntry&&[403,404].includes(response.status)&&!missingApplication&&body.error?.code!=='MERCHANT_SETTING_FORBIDDEN'){
          adminIdleScope?.invalidate();adminIdleScope=null;clearPrivateMerchant();clearAccount();
          if(isAccount()){el('qualificationWorkspace').hidden=false;el('qualificationStatus').textContent=body.error?.message||'目前無法確認管理員資格，請重新檢查。';}
        }
        if(response.status===401 && ['AUTH_INVALID','AUTH_REQUIRED','TENANT_REAUTH_REQUIRED'].includes(body.error?.code))
          showLoginGate(merchantEntry?(body.error?.message || '一般管理員 LINE 驗證已失效，請重新登入。'):'總管理員 LINE 驗證已失效，請確認專用 LINE Login Channel。');
        throw Object.assign(new Error(body.error?.message || '操作未完成。'),{code:body.error?.code,status:response.status});
      }
      // A completed root write makes any older in-flight background snapshot obsolete.
      if(!merchantEntry&&!['platform.bootstrap','platform.qualification.list','platform.qualification.removalPreview','platform.root.mobilerun.settings.read','platform.root.mobilerun.reports'].includes(action))rootRevision++;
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
  let reconcileMerchantOperatorSettings=()=>Promise.resolve();
  let openMerchantOperatorReview=()=>{};
  let updateMerchantOperatorTenantButtons=()=>{};
  function installMerchantOperatorReview(){
    if(merchantEntry)return;
    const featureLabels={membership:rootPermissionLabels.membership,points:rootPermissionLabels.points,events:rootPermissionLabels.events,
      calendar:rootPermissionLabels.calendar,booking:rootPermissionLabels.booking,frontdesk:'櫃檯',integrations:'整合服務',testing:'測試',usage:'使用紀錄'};
    const actionLabels={
      'membership.manage':'會員卡：完整管理會員資料、階級與條款',
      'membership.member-status':'會員卡：啟用或停用會員',
      'membership.member-removal':'會員卡：移除會員資料',
      'membership.member-logout':'會員卡：強制會員下線',
      'membership.grant-presets':'會員卡：編輯發放預設訊息',
      'membership.tiers':'會員卡：等級、卡面與特權',
      'membership.records':'會員卡：查看使用紀錄',
      'membership.terms':'會員卡：會員申請條款',
      'membership.grant':'補登會員服務時數',
      'points.manage':'管理集點卡及兌換券',
      'points.grant':'發放點數',
      'events.manage':'活動票券：完整管理票券及發放規則',
      'events.tiers':'活動票券：會員階級顯示規則',
      'events.services':'活動票券：預約項目限制',
      'events.amount':'活動票券：一般預約最低金額',
      'events.party':'活動票券：一般預約人數條件',
      'events.validity':'活動票券：票券使用期限',
      'events.grant':'手動發放票券',
      'events.member360-direct-award':'會員 360：直接發放活動票券',
      'calendar.manage':'會員活動：完整新增、修改與移除活動',
      'calendar.tiers':'會員活動：會員階級顯示規則',
      'calendar.services':'會員活動：使用條件',
      'calendar.amount':'會員活動：最低預約金額條件',
      'calendar.party':'會員活動：人數限制方式',
      'booking.messages':'預約管理：訊息設定',
      'booking.risk':'預約管理：爽約與線上限制',
      'booking.customer':'預約管理：用戶預約',
      'booking.technician-review':'技師：技師申請審核',
      'booking.technician-profile':'編輯技師基本資料（名稱、性別）',
      'booking.technician-services':'編輯個別技師可服務的項目',
      'booking.technician-parameters':'編輯技師預約參數',
      'booking.review':'確認、拒絕預約與標記未到',
      'booking.edit':'新增、修改與取消預約',
      'booking.complete':'確認服務完成與處理收據',
      'booking.settings':'管理預約規則、服務項目與通知文案',
      'booking.roster':'管理技師、清單排序、班表與排休',
      'frontdesk.manage':'管理櫃檯人員及設定',
      'testing.manage':'執行測試及管理測試資料'
    };
    const detailGroupLabels={
      'membership':'會員與集點','points':'會員與集點',
      'events':'活動與票券','calendar':'活動與票券',
      'booking':'預約與櫃檯','frontdesk':'預約與櫃檯',
      'testing':'測試','integrations':'整合服務',
    };
    const detailGroupName=key=>['booking.technician-review','booking.technician-profile','booking.technician-services','booking.technician-parameters','booking.roster'].includes(key)
      ?'技師':detailGroupLabels[key.split('.')[0]]||'其他操作';
    const detailGroupDescriptions={
      '會員與集點':'會員資料、服務時數與點數',
      '活動與票券':'活動使用條件、票券規則與發放',
      '預約與櫃檯':'預約處理、服務規則與櫃檯設定',
      '技師':'申請審核、基本資料、服務項目、預約參數與班表排休',
      '測試':'測試功能與測試資料'
    };
    let detailPanelSequence=0;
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
    let busy=false,operators=[],operatorsLoadedFor=null,selectedTenantId='',selectedOwnerId='';
    const pendingPurges=new Map();
    // Filters and reopening can reuse a row after a write but before a successful list read.
    // Bind the lock to that snapshot only. A fresh response supplies new objects.
    const staleOperatorRows=new WeakSet();
    let settingsEpoch=0,settingsRead=null;
    const settingsForms=new Map(),settingsMounts=new Map(),operatorCards=new Map();
    let ownerCard=null;
    const unavailableTenants=new Set();
    const permissionHeading='此管理員獨立功能權限';
    function createPermissionGroup(){
      const group=document.createElement('div');group.setAttribute('role','group');
      group.setAttribute('aria-label',permissionHeading);
      const heading=document.createElement('p');heading.className='merchant-operator-feature-heading';
      heading.textContent=permissionHeading;group.append(heading);
      return group;
    }
    function createFunctionOperationsGroup(){
      const fields=document.createElement('fieldset');fields.className='merchant-operator-settings';
      const legend=document.createElement('legend');legend.textContent='此管理員的功能及操作';
      fields.append(legend);return fields;
    }
    function mountSettings(features,lineUserId,accessVersion){
      settingsMounts.set(lineUserId,{features,accessVersion,labels:[]});
    }
    function currentSettingsForm(lineUserId,accessVersion){
      const entry=settingsForms.get(lineUserId);
      return entry?.accessVersion===accessVersion?entry.form:null;
    }
    function syncSettingsForms(){
      for(const [lineUserId,mount] of settingsMounts){
        const form=currentSettingsForm(lineUserId,mount.accessVersion);
        if(mount.labels===form?.labels||(!form&&!mount.labels.length))continue;
        for(const label of mount.labels)label.remove();
        mount.labels=form?.labels||[];
        mount.features.append(...mount.labels);
      }
    }
    function createSettingsForm(item,tenantId,current){
      const labels=[],inputs={};
      const keys=['memberLineSettings','clientPageTitle',...(typeof item.grants?.merchantName==='boolean'?['merchantName']:[])];
      for(const key of keys){
        const wrap=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.name=key;input.checked=item.grants?.[key]===true;
        inputs[key]=input;wrap.append(input,document.createTextNode(permissionLabel(key)));labels.push(wrap);
      }
      const changed=()=>current()&&labels[0].isConnected&&keys.some(key=>inputs[key].checked!==(item.grants?.[key]===true));
      async function save(){
        if(!changed())return false;
        const choices=Object.fromEntries(keys.filter(key=>key!=='merchantName'||inputs[key].checked!==item.grants.merchantName)
          .map(key=>[key,inputs[key].checked]));
        const answer=await request('platform.root.merchant-settings.save',{tenantId,targetLineUserId:item.lineUserId,
          expectedVersion:item.grants.version,accessVersion:item.accessVersion,...choices});
        if(!Number.isSafeInteger(answer.grants?.version)
          ||Object.keys(choices).some(key=>answer.grants[key]!==choices[key]))throw uncertainError();
        item.grants={...item.grants,...answer.grants};return true;
      }
      function reconcile(next){
        if(!Number.isSafeInteger(next.grants?.version)||next.grants.version<item.grants?.version)return 'unchanged';
        if(keys.includes('merchantName')!==(typeof next.grants.merchantName==='boolean'))return changed()?'draft':'replace';
        const local=Object.fromEntries(keys.filter(key=>inputs[key].checked!==(item.grants?.[key]===true))
          .map(key=>[key,inputs[key].checked]));
        item=next;
        // Each setting is a boolean. A remote change to a locally edited field
        // either converges to the same value or leaves the local edit intact.
        for(const key of keys)inputs[key].checked=Object.hasOwn(local,key)?local[key]:next.grants[key]===true;
        return 'unchanged';
      }
      function reset(){
        for(const key of keys)inputs[key].checked=item.grants?.[key]===true;
      }
      return {labels,changed,save,reconcile,reset};
    }
    function clearSettingsForms(){
      settingsEpoch++;settingsRead=null;settingsForms.clear();syncSettingsForms();
      settingsFeedback.textContent='';
    }
    function clearUnavailableTenant(tenantId){
      unavailableTenants.add(tenantId);counts.textContent='';
      clearSettingsForms();render();
    }
    // A successful first write remains committed even if the second invalidates the editor.
    function savedSettingsNotice(saved,error){
      if(!saved)return '';
      return error.status===409?'LINE 與網頁抬頭已儲存，其餘功能未儲存。':'LINE 與網頁抬頭已儲存，其餘功能請重新確認。';
    }
    function tenantGone(error,tenantId,notice=''){
      if(error.status!==404||error.code!=='PLATFORM_TENANT_NOT_FOUND')return false;
      clearUnavailableTenant(tenantId);
      settingsFeedback.textContent=notice+(error.message||'找不到商家，請重新確認。');
      return true;
    }
    async function refreshSettingsGrants(tenantId,{reconcile=false}={}){
      if(reconcile&&(busy||settingsRead||document.hidden||navigator.onLine===false))return;
      if(!tenantId||!panel.open||!state.idToken)return;
      const epoch=settingsEpoch,token=state.idToken;
      const current=()=>state.idToken===token&&panel.open&&selectedTenantId===tenantId&&settingsEpoch===epoch;
      const read={};settingsRead=read;
      if(!reconcile)settingsFeedback.textContent='正在讀取 LINE 與網頁抬頭權限…';
      try{
        // A settings-only read cannot restore a tenant's cached operator list.
        const restored=unavailableTenants.has(tenantId);
        const fullSnapshot=reconcile||restored;
        const wantOwner=reconcile&&ownerCard?.control.wantsSync()===true;
        const result=await request('platform.root.merchant-settings.list',fullSnapshot
          ?{tenantId,live:true,...(wantOwner?{includeOwner:true}:{})}:{tenantId});
        if(settingsRead!==read||!current()||(reconcile&&(busy||document.hidden)))return;
        if(!Array.isArray(result?.administrators)||(fullSnapshot&&(result.tenantId!==tenantId||
          !Array.isArray(result.operators)||result.operators.some(row=>row?.tenantId!==tenantId))))throw uncertainError();
        // A takeover can replace the owner without changing any operator rows.
        // Discard forms tied to the two roles that changed, never another person's draft.
        const ownerId=result.administrators.find(item=>item.owner===true&&item.accessVersion===0)?.lineUserId;
        const ownerChanged=Boolean(ownerId&&ownerId!==selectedOwnerId);
        const focusOwner=ownerChanged&&ownerCard?.card.contains(document.activeElement);
        if(ownerChanged){
          for(const id of [selectedOwnerId,ownerId]){settingsMounts.delete(id);settingsForms.delete(id);}
          ownerCard?.card.remove();selectedOwnerId=ownerId;ownerCard=null;
          const tenant=state.tenants.find(entry=>entry.id===tenantId);
          if(tenant)tenant.ownerLineUserId=ownerId;
          feedback.textContent='商家管理員已變更，請核對新管理員的權限。';
        }
        let renderChanges=ownerChanged;
        if(fullSnapshot){
          unavailableTenants.delete(tenantId);
          const previous=operators.filter(row=>row.tenantId===tenantId);
          if(restored||JSON.stringify(previous)!==JSON.stringify(result.operators)){
            operators=operators.filter(row=>row.tenantId!==tenantId).concat(result.operators);
            updateTenantButtons();
            renderChanges=true;
          }
        }
        if(renderChanges)render({reconcile:true});
        if(focusOwner)ownerCard?.card.querySelector('summary').focus();
        if(wantOwner&&!ownerChanged)ownerCard?.control.applySnapshot(result.ownerPermissions);
        const available=new Set();
        let hasDraft=false;
        for(const item of result.administrators){
          available.add(item.lineUserId);
          const existing=settingsForms.get(item.lineUserId);
          // The settings read can see a later version than the operator list.
          // Keep a conflicted draft together until the reviewer reloads it.
          const operator=operatorCards.get(item.lineUserId);
          if(existing&&operator){
            if(!operator.blocked&&existing.accessVersion!==item.accessVersion&&operator.dirty())operator.block();
            if(operator.blocked)continue;
          }
          if(existing&&existing.accessVersion===item.accessVersion){
            const resolution=existing.form.reconcile(item);
            if(resolution==='draft')hasDraft=true;
            if(resolution!=='replace')continue;
          }
          settingsForms.set(item.lineUserId,{form:createSettingsForm(item,tenantId,current),accessVersion:item.accessVersion});
        }
        for(const id of settingsForms.keys())if(!available.has(id))settingsForms.delete(id);
        syncSettingsForms();
        settingsFeedback.textContent=hasDraft?'權限已在其他視窗更新。此處保留你未儲存的修改；請先重新確認。':'';
      }catch(error){
        if(settingsRead!==read||!current())return;
        // A suspended or expired tenant rejects the entire snapshot, including the owner.
        if((error.status===403&&error.code==='BUSINESS_FORBIDDEN')||
           (error.status===404&&error.code==='PLATFORM_TENANT_NOT_FOUND')){
          clearUnavailableTenant(tenantId);
        }
        settingsFeedback.textContent=error.message||'無法讀取 LINE 與網頁抬頭權限。';
      }finally{if(settingsRead===read)settingsRead=null;}
    }
    function buildGrantChoices(item){
      const features=document.createElement('div');features.className='features merchant-operator-features';
      features.dataset.operatorGrantOwner=item.lineUserId;
      const featureInputs=new Map(),inferredFeatures=new Set();
      for(const [key,label] of Object.entries(featureLabels)){
        if(item.tenantFeatures?.[key]!==true)continue;
        const field=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.value=key;input.checked=item.featureGrants?.[key]===true;
        input.disabled=item.status==='removed';field.append(input,document.createTextNode(label));features.append(field);
        featureInputs.set(key,input);
      }
      if(!features.children.length){
        const unavailable=document.createElement('p');unavailable.className='hint';
        unavailable.textContent='此商家目前未開放可授予的管理功能。';features.append(unavailable);
      }
      const detailFields=document.createElement('fieldset');detailFields.className='merchant-operator-settings';
      const detailLegend=document.createElement('legend');detailLegend.textContent='操作細項';detailFields.append(detailLegend);
      const initialDetailMode=Array.isArray(item.actionGrants);
      let detailMode=initialDetailMode;
      const resetDetails=document.createElement('button');resetDetails.type='button';resetDetails.className='secondary';
      resetDetails.textContent='取消細項設定';
      const detailHelp=document.createElement('div');detailHelp.className='merchant-operator-detail-guide';
      const detailSteps=document.createElement('ol');
      for(const text of ['展開要調整的分類','直接勾選操作，不必先勾上方功能','確認後儲存或更新核准功能']){
        const step=document.createElement('li');step.textContent=text;detailSteps.append(step);
      }
      const detailExample=document.createElement('p');detailExample.hidden=!featureInputs.has('points');
      const detailExampleTitle=document.createElement('strong');detailExampleTitle.textContent='只讓這位管理員發點數？';
      detailExample.append(detailExampleTitle,document.createTextNode(' 展開「會員與集點」，只勾「發放點數」。'));
      const detailRules=document.createElement('div');
      const detailRulesTitle=document.createElement('button');detailRulesTitle.type='button';
      detailRulesTitle.className='secondary merchant-operator-detail-rules';detailRulesTitle.textContent='查看授權規則';
      detailRulesTitle.setAttribute('aria-expanded','false');
      const detailRulesText=document.createElement('p');detailRulesText.hidden=true;
      detailRulesText.id='merchant-operator-detail-rules-'+(++detailPanelSequence);
      detailRulesTitle.setAttribute('aria-controls',detailRulesText.id);
      detailRulesTitle.addEventListener('click',()=>{
        detailRulesText.hidden=!detailRulesText.hidden;
        detailRulesTitle.setAttribute('aria-expanded',String(!detailRulesText.hidden));
      });
      detailRulesText.textContent='勾選操作會切換為細項設定。要開放整組操作，可選擇該組的「完整管理」（如有提供）。會員使用紀錄需單獨勾選。直接發券須能開啟會員 360。';
      detailRules.append(detailRulesTitle,detailRulesText);
      detailHelp.append(detailSteps,detailExample,detailRules);
      const detailChoices=document.createElement('div');detailChoices.className='merchant-operator-detail-groups';
      const detailInputs=new Map(),detailGroups=new Map();
      const emptyDetails=document.createElement('p');emptyDetails.className='hint';
      emptyDetails.textContent='此商家目前沒有可設定的操作細項。';
      let groupsInitialized=false;
      function detailGroup(name){
        if(detailGroups.has(name))return detailGroups.get(name);
        const group=document.createElement('div');group.className='merchant-operator-detail-group';
        const heading=document.createElement('button');heading.type='button';
        heading.className='merchant-operator-detail-toggle';
        const label=document.createElement('span');label.className='merchant-operator-detail-name';label.textContent=name;
        const description=document.createElement('span');description.className='merchant-operator-detail-description';
        description.textContent=detailGroupDescriptions[name]||'查看這組可調整的操作';
        label.append(description);
        const count=document.createElement('span');count.className='merchant-operator-detail-count';
        const panel=document.createElement('div');panel.className='features merchant-operator-settings-choices';
        panel.id='merchant-operator-detail-panel-'+(++detailPanelSequence);
        heading.append(label,count);heading.setAttribute('aria-controls',panel.id);
        const expand=open=>{
          heading.setAttribute('aria-expanded',String(open));
          panel.hidden=!open;
        };
        heading.addEventListener('click',()=>expand(panel.hidden));expand(false);
        group.append(heading,panel);detailChoices.append(group);
        const entry={group,panel,count,expand,fields:[]};detailGroups.set(name,entry);
        return entry;
      }
      for(const [key,label] of Object.entries(actionLabels)){
        const feature=key.split('.')[0];
        if(!featureInputs.has(feature)
           ||(key==='events.member360-direct-award'&&!featureInputs.has('membership'))
           ||(['booking.technician-review','booking.technician-profile','booking.technician-services','booking.technician-parameters'].includes(key)&&item.tenantFeatures?.technician===false))continue;
        const row=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.value=key;
        input.checked=key==='membership.records'
          ? featureInputs.get(feature).checked&&(!item.actionGrants?.includes('membership.records-scoped')||item.actionGrants.includes(key))
          : initialDetailMode&&item.actionGrants.includes(key);
        const group=detailGroup(detailGroupName(key));
        row.append(input,document.createTextNode(label));group.panel.append(row);
        const field={input,feature};detailInputs.set(key,field);group.fields.push(field);
      }
      detailChoices.append(emptyDetails);
      const unavailableModules=[...new Set(Object.keys(actionLabels).map(key=>key.split('.')[0]))]
        .filter(feature=>!featureInputs.has(feature)).map(feature=>featureLabels[feature]);
      if(featureInputs.has('booking')&&item.tenantFeatures?.technician===false)unavailableModules.push('技師');
      const unopened=document.createElement('p');unopened.className='merchant-operator-detail-unopened';
      unopened.hidden=unavailableModules.length===0;
      const unopenedTitle=document.createElement('strong');unopenedTitle.textContent='商家尚未開通';
      unopened.append(unopenedTitle,document.createTextNode('：'+unavailableModules.join('、')));
      function syncDetailChoices(){
        const enabledGroups=[];
        for(const group of detailGroups.values()){
          const enabled=group.fields.filter(({feature})=>featureInputs.get(feature).checked);
          const selected=enabled.filter(({input})=>input.checked).length;
          group.count.textContent=!enabled.length?'未授權':!detailMode?'沿用功能授權'
            :selected?'已選 '+selected+' 項操作':'未選細項';
          if(enabled.length)enabledGroups.push(group);
        }
        emptyDetails.hidden=detailGroups.size>0;
        resetDetails.hidden=!detailMode;
        if(detailMode&&!groupsInitialized&&enabledGroups.length){
          groupsInitialized=true;
          if(enabledGroups.length===1)enabledGroups[0].expand(true);
        }
      }
      function clearFeatureDetails(feature){
        for(const field of detailInputs.values())if(field.feature===feature)field.input.checked=false;
      }
      resetDetails.addEventListener('click',()=>{
        detailMode=false;
        // A feature inferred from an operation must not become a full module grant.
        for(const feature of inferredFeatures){
          featureInputs.get(feature).checked=false;
          clearFeatureDetails(feature);
        }
        inferredFeatures.clear();
        syncDetailChoices();
      });
      detailChoices.addEventListener('change',event=>{
        const field=detailInputs.get(event.target.value);
        if(field?.input!==event.target)return;
        const {input,feature}=field,moduleInput=featureInputs.get(feature);
        detailMode=true;
        if(input.checked&&event.target.value==='events.member360-direct-award'&&!featureInputs.get('membership').checked){
          featureInputs.get('membership').checked=true;
          inferredFeatures.add('membership');
        }
        if(input.checked&&!moduleInput.checked){
          moduleInput.checked=true;
          inferredFeatures.add(feature);
        }else if(!input.checked&&inferredFeatures.has(feature)
          &&![...detailInputs.values()].some(other=>other.feature===feature&&other.input.checked)){
          moduleInput.checked=false;
          inferredFeatures.delete(feature);
        }
        if(event.target.value==='events.member360-direct-award'&&!input.checked&&inferredFeatures.has('membership')
          &&![...detailInputs.values()].some(other=>other.feature==='membership'&&other.input.checked)){
          featureInputs.get('membership').checked=false;
          inferredFeatures.delete('membership');
        }
        syncDetailChoices();
      });
      features.addEventListener('change',event=>{
        const feature=event.target.value;
        if(featureInputs.get(feature)!==event.target)return;
        inferredFeatures.delete(feature);
        if(!event.target.checked){
          clearFeatureDetails(feature);
          if(feature==='membership'&&detailInputs.has('events.member360-direct-award'))
            detailInputs.get('events.member360-direct-award').input.checked=false;
        }
        syncDetailChoices();
      });
      syncDetailChoices();
      detailFields.append(detailHelp,detailChoices,unopened,resetDetails);
      detailFields.hidden=item.status==='removed';
      function read(){
        const selected=Object.fromEntries([...featureInputs].filter(([,input])=>input.checked).map(([key])=>[key,true]));
        const selectedActions=[...detailInputs].filter(([,field])=>detailMode&&selected[field.feature]===true&&field.input.checked).map(([key])=>key);
        if(selected.membership===true)selectedActions.push('membership.records-scoped','membership.member-actions-scoped');
        return {selected,selectedActions,detailMode};
      }
      const initial=JSON.stringify(read());
      return {features,detailFields,resetDetails,initialDetailMode,read,changed:()=>JSON.stringify(read())!==initial};
    }
    function createOwnerPermissionsControl(tenantId,ownerId,card){
      const token=state.idToken;
      const section=document.createElement('div');
      const retry=document.createElement('button');retry.type='button';retry.className='secondary';retry.hidden=true;
      retry.textContent='重新讀取個人功能權限';
      const group=document.createElement('div');group.setAttribute('role','group');
      group.setAttribute('aria-label','個人功能權限');
      const status=document.createElement('p');status.className='merchant-operator-action-note';status.setAttribute('role','status');
      const form=document.createElement('div');group.append(status,form,retry);section.append(group);
      const current=()=>section.isConnected&&state.idToken===token&&panel.open
        &&selectedTenantId===tenantId&&selectedOwnerId===ownerId;
      // WebKit can retain focus on the hidden or disabled trigger until the next paint.
      const canRestoreFocus=trigger=>current()&&card.open&&
        (document.activeElement===document.body||document.activeElement===trigger);
      const validate=value=>value?.tenantId===tenantId&&value.ownerLineUserId===ownerId
        &&Number.isSafeInteger(value.version)&&value.version>=0
        &&value.tenantFeatures&&typeof value.tenantFeatures==='object'&&!Array.isArray(value.tenantFeatures)
        &&(value.featureGrants===null||value.featureGrants&&typeof value.featureGrants==='object'&&!Array.isArray(value.featureGrants))
        &&(value.actionGrants===null||Array.isArray(value.actionGrants));
      let loading=false,loaded=false,ownerSnapshot=null,ownerControls=null;
      const dirty=()=>current()&&ownerControls&&
        (ownerControls.choices.changed()||currentSettingsForm(ownerId,0)?.changed());
      function unavailable(notice=''){
        loaded=false;form.replaceChildren();settingsMounts.delete(ownerId);settingsForms.delete(ownerId);
        ownerControls=null;ownerSnapshot=null;retry.hidden=true;
        status.textContent=notice+'此商家目前無法調整個人權限。';
      }
      function show(grants){
        if(!validate(grants))throw uncertainError();
        const inherited=grants.featureGrants===null;
        const fields=createFunctionOperationsGroup();
        const scopeNote=document.createElement('p');scopeNote.className='hint';
        scopeNote.textContent=(inherited?'目前沿用整店開通功能。':'目前使用個人自訂權限。')
          +' 此處只改這位管理員，不會開通或停用商家的功能，也不會更改總管理員的設定權限。';
        const choices=buildGrantChoices({lineUserId:ownerId,status:'active',tenantFeatures:grants.tenantFeatures,
          featureGrants:grants.featureGrants||grants.tenantFeatures,actionGrants:grants.actionGrants});
        const save=document.createElement('button');save.type='button';save.textContent='儲存個人功能權限';
        const restore=document.createElement('button');restore.type='button';restore.className='secondary';
        restore.textContent='改為沿用整店權限';restore.disabled=inherited;
        fields.append(scopeNote,choices.features,choices.detailFields);
        mountSettings(choices.features,ownerId,0);
        fields.append(save,restore);
        form.replaceChildren(fields);
        ownerSnapshot=grants;
        ownerControls={fields,save,restore,choices,conflict:false};
        syncSettingsForms();
        function reportDraft(){
          if(!ownerControls.conflict)status.textContent=dirty()?'尚未儲存個人權限變更。':'';
        }
        fields.addEventListener('change',reportDraft);
        choices.resetDetails.addEventListener('click',reportDraft);
        async function apply(useMerchantDefaults){
          if(!current()||!fields.isConnected||fields.disabled||!card.open||ownerControls?.conflict)return;
          if(busy){status.textContent='正在更新管理員資料，這次未儲存。請稍後再儲存。';return;}
          const settings=useMerchantDefaults?null:currentSettingsForm(ownerId,0);
          const settingsChanged=settings?.changed()===true;
          const saveScope=useMerchantDefaults||choices.changed()||!settingsChanged;
          const {selected,selectedActions,detailMode}=choices.read();
          if(saveScope&&!useMerchantDefaults&&!Object.keys(selected).length){
            status.textContent='請勾選至少一項此商家已開通的功能。';return;
          }
          if(useMerchantDefaults&&!window.confirm('確定讓現任商家管理員沿用此商家整店開通的功能權限？'))return;
          const trigger=useMerchantDefaults?restore:save;
          const focused=document.activeElement===trigger;
          busy=true;fields.disabled=true;retry.hidden=true;
          status.textContent='正在儲存個人功能權限…';
          let settingsSaved=false;
          try{
            if(settingsChanged)settingsSaved=await settings.save();
            if(!current())return;
            if(!saveScope){status.textContent='權限已儲存。';return;}
            const result=await request('platform.root.merchant-owner-permissions.save',{
              tenantId,targetLineUserId:ownerId,expectedVersion:grants.version,
              featureGrants:useMerchantDefaults?null:selected,
              actionGrants:!useMerchantDefaults&&detailMode?selectedActions:null,
            });
            if(!current())return;
            show(result.grants);
            status.textContent=useMerchantDefaults?'已改為沿用整店開通功能。':'個人功能權限已儲存。';
          }catch(error){
            if(!current())return;
            const partial=savedSettingsNotice(settingsSaved,error);
            if(tenantGone(error,tenantId,partial))return;
            if(error.status===403||error.status===404){unavailable(partial);return;}
            if(error.status===409){
              ownerControls.conflict=true;save.disabled=restore.disabled=true;
              retry.hidden=false;
              status.textContent=partial+'權限版本已變更。已保留草稿，請核對後重新讀取。';
            }else status.textContent=partial+(error.message||'無法儲存個人功能權限。');
          }finally{
            busy=false;fields.disabled=false;
            if(focused&&ownerControls&&canRestoreFocus(trigger)){
              const target=ownerControls.conflict?retry:fields.isConnected?trigger:ownerControls.save;
              target.focus();
            }
          }
        }
        save.addEventListener('click',()=>void apply(false));
        restore.addEventListener('click',()=>void apply(true));
      }
      async function loadOwner(){
        if(!current()||loading||!card.open)return;
        const focused=document.activeElement===retry;
        const prior=ownerControls?.fields;
        if(prior)prior.disabled=true;
        loading=true;retry.disabled=true;group.setAttribute('aria-busy','true');
        status.textContent='正在讀取個人功能權限…';
        try{
          const result=await request('platform.root.merchant-owner-permissions.get',{tenantId});
          if(!current())return;
          const discard=ownerControls?.conflict;
          show(result.grants);loaded=true;retry.hidden=true;status.textContent='';
          if(discard){
            currentSettingsForm(ownerId,0)?.reset();
            void refreshSettingsGrants(tenantId,{reconcile:true});
          }
        }catch(error){
          if(!current())return;
          if(tenantGone(error,tenantId))return;
          if(error.status===403||error.status===404){unavailable();return;}
          status.textContent=error.message||'無法讀取個人功能權限，請再試一次。';
          retry.hidden=false;
        }finally{
          if(prior)prior.disabled=false;
          loading=false;retry.disabled=false;group.removeAttribute('aria-busy');
          if(focused&&canRestoreFocus(retry))
            (retry.hidden?ownerControls?.save:retry)?.focus();
        }
      }
      retry.addEventListener('click',()=>{
        if(!current()||busy||loading)return;
        if(ownerControls?.conflict&&!window.confirm('捨棄未儲存的個人權限草稿並讀取最新設定？'))return;
        void loadOwner();
      });
      card.addEventListener('toggle',()=>{
        if(!current()||!card.open)return;
        if(!loaded)void loadOwner();
        else void refreshSettingsGrants(tenantId,{reconcile:true});
      });
      return {section,dirty,inUse:()=>current()&&(card.open||dirty()),
        wantsSync:()=>loaded&&!loading&&card.open&&current(),applySnapshot(next){
        if(!loaded||loading||!current()||!ownerControls)return;
        if(next===null){unavailable();return;}
        if(!validate(next)||next.version<ownerSnapshot.version||JSON.stringify(next)===JSON.stringify(ownerSnapshot))return;
        if(dirty()){
          ownerControls.conflict=true;ownerControls.save.disabled=ownerControls.restore.disabled=true;
          retry.hidden=false;status.textContent='這位管理員的權限已變更。已保留草稿，請核對後重新讀取。';return;
        }
        show(next);retry.hidden=true;status.textContent='';
      }};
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
    function render({reconcile=false,refreshOperators=false,discardConflicts=false}={}){
      if(filter.value!==renderedFilter){
        if(busy||!canDiscardDrafts()){filter.value=renderedFilter;return;}
        // Filtering rebuilds the personal controls but reuses the settings form.
        for(const entry of settingsForms.values())entry.form.reset();
        renderedFilter=filter.value;
      }
      // A successful review refreshes the whole list. Keep unrelated drafts and
      // let the existing role, status and version checks reconcile each one.
      if(refreshOperators){
        for(const [id,entry] of operatorCards){
          if(entry.blocked ? !discardConflicts : entry.dirty())continue;
          settingsMounts.delete(id);settingsForms.delete(id);operatorCards.delete(id);
        }
        reconcile=ownerCard?.control.inUse()||operatorCards.size>0;
      }
      if(!reconcile){list.replaceChildren();settingsMounts.clear();operatorCards.clear();ownerCard=null;}
      if(!selectedTenantId||unavailableTenants.has(selectedTenantId))return;
      const mine=operators.filter(item=>item.tenantId===selectedTenantId&&item.lineUserId!==selectedOwnerId);
      counts.textContent='待審核 '+mine.filter(o=>o.status==='pending').length
        +' · 已核准 '+mine.filter(o=>o.status==='active').length
        +' · 已停權 '+mine.filter(o=>o.status==='suspended').length
        +' · 已移除 '+mine.filter(o=>o.status==='removed').length;
      const rows=mine.filter(item=>filter.value==='all'||(filter.value==='current'?item.status!=='removed':item.status===filter.value));
      const showOwner=selectedOwnerId&&['all','current','active'].includes(filter.value);
      if(!rows.length&&!showOwner){
        if(reconcile&&list.firstElementChild?.classList.contains('merchant-operator-empty')&&
          list.firstElementChild.textContent===(mine.length===0?'此商家目前沒有一般管理員申請紀錄。':'此商家在所選狀態下沒有管理員。'))return;
        list.replaceChildren();settingsMounts.clear();operatorCards.clear();ownerCard=null;
        const empty=document.createElement('p');empty.className='merchant-operator-empty';
        empty.textContent=mine.length===0?'此商家目前沒有一般管理員申請紀錄。':'此商家在所選狀態下沒有管理員。';
        list.append(empty);return;
      }
      let section=list.firstElementChild;
      if(section?.dataset.merchantOperatorTenant!==selectedTenantId){
        section=document.createElement('section');section.dataset.merchantOperatorTenant=selectedTenantId;
        section.className='merchant-operator-group';list.replaceChildren(section);
      }
      const wanted=new Set();
      let position=section.firstElementChild;
      function place(card){
        if(card!==position)section.insertBefore(card,position);
        position=card.nextElementSibling;wanted.add(card);
      }
      if(showOwner&&ownerCard?.ownerId===selectedOwnerId)place(ownerCard.card);
      else if(showOwner){
        const card=document.createElement('details');card.className='merchant-operator-person';
        card.dataset.merchantOwnerLineUserId=selectedOwnerId;
        const summary=document.createElement('summary');
        const identity=document.createElement('span');identity.className='merchant-operator-identity';
        const person=document.createElement('strong');person.textContent='現任商家管理員';
        const id=document.createElement('small');id.textContent='識別末四碼 '+selectedOwnerId.slice(-4);
        identity.append(person,id);summary.append(identity);
        const content=document.createElement('div');content.className='merchant-operator-person-body';
        // Whole-merchant activation and this person's restrictions are separate.
        const grant=document.createElement('button');grant.type='button';grant.className='secondary';
        grant.textContent='調整已核准功能';
        const ownerTenantId=selectedTenantId;
        grant.addEventListener('click',()=>{
          if(busy||!panel.open||selectedTenantId!==ownerTenantId)return;
          const tenant=state.tenants.find(entry=>entry.id===ownerTenantId);
          if(tenant)openGrantDialog(tenant);
        });
        const permissions=createPermissionGroup();
        const control=createOwnerPermissionsControl(ownerTenantId,selectedOwnerId,card);
        permissions.append(control.section);
        content.append(grant,permissions);
        ownerCard={card,ownerId:selectedOwnerId,control};
        card.append(summary,content);place(card);
      }else if(ownerCard){settingsMounts.delete(ownerCard.ownerId);ownerCard=null;}
      // The composite merchant + LINE user is authoritative; never review by display name.
      const included=new Set();
      for(const item of rows){
        included.add(item.lineUserId);
        const existing=operatorCards.get(item.lineUserId);
        const signature=JSON.stringify(item);
        if(existing?.signature===signature){place(existing.card);continue;}
        if(existing&&existing.status===item.status&&existing.role===item.role&&existing.dirty()){
          existing.block();place(existing.card);continue;
        }
        if(existing){settingsMounts.delete(item.lineUserId);settingsForms.delete(item.lineUserId);}
        const card=document.createElement('details');card.className='merchant-operator-person';
        card.dataset.operatorLineUserId=item.lineUserId;
        card.open=existing?.card.open??(item.status==='pending');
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
        const {features,detailFields,initialDetailMode,read:readGrants,changed:grantsChanged}=buildGrantChoices(item);
        const actions=document.createElement('div');actions.className='merchant-operator-actions';
        const note=document.createElement('p');note.className='merchant-operator-action-note';note.setAttribute('role','status');
        const remove=document.createElement('button');remove.type='button';remove.className='secondary merchant-operator-danger';
        remove.textContent='永久移除管理員';remove.dataset.removeMerchantOperator='true';
        function removeOperatorCard(){
          operators=operators.filter(row=>row.tenantId!==item.tenantId||row.lineUserId!==item.lineUserId);
          settingsForms.delete(item.lineUserId);
          render({reconcile:true});updateTenantButtons();
        }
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
            removeOperatorCard();
            feedback.textContent='已永久移除此商家的管理員資料。';
          }catch(error){
            if([404,409].includes(error.status)){
              pendingPurges.delete(key);
              if(!panel.open||selectedTenantId!==item.tenantId||!card.isConnected)return;
              if(error.status===404&&error.code==='PLATFORM_APPLICATION_NOT_FOUND')removeOperatorCard();
              else if(error.status===404&&error.code==='PLATFORM_TENANT_NOT_FOUND')clearUnavailableTenant(item.tenantId);
              else entry.block();
              await refresh(true);
              feedback.textContent='名單可能已更新，請重新確認後再操作。';
            }else note.textContent=error.message||'移除結果尚未確認，請重試同一操作。';
          }finally{
            busy=false;
            for(const button of buttons)button.disabled=entry.blocked===true&&actions.contains(button);
          }
        });
        if(item.status!=='removed'){
          const approve=document.createElement('button');approve.type='button';
          approve.textContent=item.status==='active'?'更新核准功能':'核准所選功能';
          const suspend=document.createElement('button');suspend.type='button';suspend.className='secondary';suspend.textContent='停權';
          async function save(decision){
            if(busy||!panel.open||selectedTenantId!==item.tenantId)return;
            const settings=decision==='active'?currentSettingsForm(item.lineUserId,item.version):null;
            const settingsChanged=settings?.changed()===true;
            const saveScope=decision!=='active'||grantsChanged()||!settingsChanged;
            const {selected,selectedActions,detailMode}=readGrants();
            if(saveScope&&decision==='active'&&!Object.keys(selected).length){note.textContent='請勾選至少一項此商家已開放的功能。';return;}
            if(decision==='suspended'&&!window.confirm('確定停權此管理員？後台權限與通知綁定會立即失效。'))return;
            busy=true;for(const button of [approve,suspend,remove,reload,close])button.disabled=true;
            for(const input of features.querySelectorAll('input'))input.disabled=true;
            detailFields.disabled=true;
            note.textContent='正在確認權限異動…';
            let settingsSaved=false,reviewing=false;
            try{
              if(settingsChanged)settingsSaved=await settings.save();
              if(!panel.open||selectedTenantId!==item.tenantId||!card.isConnected)return;
              if(!saveScope){note.textContent='權限已儲存。';return;}
              reviewing=true;
              await request('platform.root.merchant-operator.review',{
                tenantId:item.tenantId,targetLineUserId:item.lineUserId,expectedVersion:item.version,
                decision,...(decision==='active'?{features:selected,
                  ...(detailMode?{actionGrants:selectedActions}
                    :initialDetailMode?{actionGrants:null}:{})
                }:{})
              });
              entry.committed=true;staleOperatorRows.add(item);
              await refresh(true);
              if(card.isConnected){
                functionOperations.disabled=true;
                note.textContent='此管理員的變更已儲存，請按「更新名單」確認最新權限。';return;
              }
              feedback.textContent=decision==='suspended'?'已停權該管理員，其權限已撤銷。':'功能授權已更新，請該管理員重新登入。';
            }catch(error){
              if(!panel.open||selectedTenantId!==item.tenantId)return;
              const partial=savedSettingsNotice(settingsSaved,error);
              if(tenantGone(error,item.tenantId,partial))return;
              // Only the review RPC reserves BUSINESS_FORBIDDEN for the whole tenant.
              // Saving settings can return it for one administrator who lost access.
              const forbidden=error.status===403&&error.code==='BUSINESS_FORBIDDEN';
              if(reviewing&&forbidden){
                clearUnavailableTenant(item.tenantId);
                settingsFeedback.textContent=partial+(error.message||'已無法調整此商家的權限。');
                return;
              }
              if(forbidden||
                 (error.status===404&&error.code==='PLATFORM_APPLICATION_NOT_FOUND')){
                removeOperatorCard();
                feedback.textContent=partial+'已無法調整這位管理員，請更新名單。';
              }else if(error.status===409){
                entry.block();
                await refresh(true).catch(()=>{});
                feedback.textContent=partial+'名單版本已變動，請重新確認最新權限後操作。';
              }else{
                note.textContent=partial+(error.message||'操作結果尚未確認，請更新名單確認，避免重複送出。');
              }
            }finally{
              busy=false;reload.disabled=close.disabled=false;
              if(!entry.blocked&&!entry.committed){
                for(const button of [approve,suspend,remove])button.disabled=false;
                for(const input of features.querySelectorAll('input'))input.disabled=false;
                detailFields.disabled=false;
              }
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
        const functionOperations=createFunctionOperationsGroup();
        functionOperations.append(features,detailFields);
        if(item.status==='active'&&item.role==='operator_admin'){
          mountSettings(features,item.lineUserId,item.version);
        }
        permissions.append(functionOperations);
        content.append(requested,permissions,actions,note);
        card.append(summary,content);place(card);
        const entry={card,signature,status:item.status,role:item.role,
          dirty:()=>!entry.committed&&(grantsChanged()||currentSettingsForm(item.lineUserId,item.version)?.changed()===true),
          block(){
            staleOperatorRows.add(item);
            entry.blocked=true;functionOperations.disabled=true;
            actions.querySelectorAll('button').forEach(button=>{button.disabled=true;});
            note.textContent='這位管理員的權限已變更。保留草稿；請先核對再用「更新名單」。';
          },
        };
        if(staleOperatorRows.has(item)){
          entry.block();
          note.textContent='名單可能已變更。請按「更新名單」後再操作。';
        }
        operatorCards.set(item.lineUserId,entry);
      }
      for(const [id] of operatorCards){
        if(!included.has(id)){operatorCards.delete(id);settingsMounts.delete(id);}
      }
      for(const child of Array.from(section.children))if(!wanted.has(child))child.remove();
      syncSettingsForms();
    }
    async function refresh(force=false){
      if((busy&&!force)||!state.idToken)return;
      const readToken=state.idToken;
      busy=true;reload.disabled=true;feedback.textContent='正在讀取管理員審核情況…';
      try{
        const result=await request('platform.root.merchant-operator.list');
        if(!state.idToken){operators=[];operatorsLoadedFor=null;list.replaceChildren();return;}
        if(state.idToken!==readToken)return;
        if(!Array.isArray(result?.operators))throw uncertainError();
        operators=result.operators;operatorsLoadedFor=readToken;
        updateTenantButtons();
        if(panel.open){
          render({refreshOperators:true,discardConflicts:!force});
          void refreshSettingsGrants(selectedTenantId);
        }
        feedback.textContent='已更新管理員名單。';
      }catch(error){if(state.idToken===readToken)feedback.textContent=error.message||'無法讀取一般管理員審核紀錄。';}
      finally{
        busy=false;reload.disabled=false;
        // If a different root login opened the editor during the old read,
        // finish the single-flight read before starting one fresh authorized read.
        if(panel.open&&state.idToken&&state.idToken!==readToken&&operatorsLoadedFor!==state.idToken)void refresh();
      }
    }
    function canDiscardDrafts(){
      const dirty=ownerCard?.control.dirty()||[...operatorCards.values()].some(entry=>entry.dirty());
      return !dirty||window.confirm('管理員的個人權限尚未儲存，確定捨棄修改？');
    }
    let renderedFilter=filter.value;
    openMerchantOperatorReview=tenant=>{
      if(!state.idToken||!tenant?.id||panel.open)return;
      selectedTenantId=tenant.id;selectedOwnerId=tenant.ownerLineUserId||'';
      if(operatorsLoadedFor!==state.idToken){operators=[];operatorsLoadedFor=null;}
      clearSettingsForms();
      merchantName.textContent=tenant.name+' · 僅管理此商家的申請與權限';
      filter.value='current';renderedFilter=filter.value;
      feedback.textContent='';
      render();
      panel.showModal();
      // A successfully loaded empty list is authoritative for this login.
      // Reopening a merchant must not restart a global read and erase the editor.
      if(operatorsLoadedFor!==state.idToken)void refresh();else void refreshSettingsGrants(selectedTenantId);
    };
    close.addEventListener('click',()=>{if(!busy&&canDiscardDrafts())panel.close();});
    panel.addEventListener('cancel',event=>{if(busy||!canDiscardDrafts())event.preventDefault();});
    panel.addEventListener('close',()=>{if(panel.open)return;selectedTenantId='';selectedOwnerId='';clearSettingsForms();feedback.textContent='';});
    filter.addEventListener('change',render);
    reload.addEventListener('click',()=>{
      if([...operatorCards.values()].some(entry=>entry.blocked)&&
        !window.confirm('捨棄版本衝突的共同管理員草稿並讀取最新設定？'))return;
      void refresh();
    });
    reconcileMerchantOperatorSettings=()=>refreshSettingsGrants(selectedTenantId,{reconcile:true});
    window.addEventListener('online',()=>{if(panel.open)void reconcileMerchantOperatorSettings();});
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
    const start=tenant.startsAt||tenant.createdAt;
    const effective=document.createElement('span');
    effective.textContent='開始時間：'+window.PlatformExpiryTerm.taipeiDateTime(start)+(tenant.notStarted?'（尚未開放）':'');
    const days=tenant.expiryMode==='exact'?null:window.PlatformExpiryTerm.termDays(start,tenant.expiresAt);
    duration.textContent='使用期限：'+(days!==null?days+' 天':tenant.expiresAt?'指定到期時間':'無期限');
    const expires=document.createElement('span');
    expires.textContent='到期時間：'+(tenant.expiresAt?window.PlatformExpiryTerm.taipeiDateTime(tenant.expiresAt):'無到期日');
    const daysLeft=window.PlatformExpiryTerm.remainingDays(tenant.expiresAt,Math.max(Date.now(),Date.parse(start)||0));
    const remaining=document.createElement('strong');
    remaining.textContent=daysLeft===null?'剩餘天數：無期限':daysLeft===0?'剩餘天數：已到期':'剩餘天數：'+daysLeft+' 天';
    if(daysLeft===0)remaining.className='expired';
    container.append(started,effective,duration,expires,remaining);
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
      const badge=document.createElement('span');badge.className='badge';badge.textContent=tenant.status==='suspended'?'已停用':tenant.notStarted?'尚未到使用開始時間':tenant.expired?'使用期限已到':tenant.onboarding?.adminReady?'已核准・可立即使用'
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
      if(!merchantEntry&&rootCanEnterMerchant&&tenant.status==='active'&&!tenant.notStarted&&!tenant.expired){
        const entryGroup=actionGroup('總管理員設定','tenant-settings-actions');
        const surfaces=[['admin','管理商家'],['frontdesk','櫃檯設定']];
        if(tenant.features.booking===true&&tenant.features.technician===false)
          surfaces.push(['admin','預存技師班表',true]);
        if(['membership','points','events','calendar','booking'].some(feature=>tenant.features[feature]!==true))
          surfaces.push(['admin','未開通功能預先設定',false,true]);
        for(const [surface,label,prepareTechnicians,prepareFeatures] of surfaces){
          const entry=document.createElement('a');
          if(!window.NativeMerchantWorkbench)continue;
          entry.href=window.NativeMerchantWorkbench.entry(tenant.slug,surface,{prepareTechnicians,prepareFeatures});entry.textContent=label;
          entry.addEventListener('click',async event=>{
            if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            event.preventDefault();
            if(openingNativeMerchant)return;
            entry.setAttribute('aria-busy','true');
            el('platformStatus').textContent='正在開啟商家工作台…';
            try{await openNativeMerchant(surface,tenant.slug,{prepareTechnicians,prepareFeatures});}
            catch(error){if(workspaceAlive())el('platformStatus').textContent=error?.message||'無法開啟商家工作台。';}
            finally{entry.removeAttribute('aria-busy');}
          });
          entryGroup.append(entry);
        }
      }
      const settings=actionGroup('商家設定','tenant-settings-actions');
      if(!merchantEntry&&el('portalIdleDialog')){const idle=document.createElement('button');idle.type='button';idle.className='secondary';idle.textContent='設定閒置下線';idle.addEventListener('click',()=>void openPortalIdleDialog(tenant));settings.append(idle);}
      if(!merchantEntry&&rootCanEnterMerchant&&window.MerchantNameEditor){
        const rename=document.createElement('button');rename.type='button';rename.className='secondary';
        rename.textContent='修改商家名稱';
        rename.addEventListener('click',()=>{
          const current=state.tenants.find(row=>row.id===tenant.id);
          if(!current)return;
          const token=state.idToken;
          window.MerchantNameEditor.open({tenant:current,opener:rename,
            valid:()=>workspaceAlive()&&state.idToken===token&&rootCanEnterMerchant,
            save:payload=>request('platform.root.merchant-name.save',{...payload,tenantId:current.id}),
            onSaved:updated=>{
              state.tenants=state.tenants.map(row=>row.id===updated.id?{...row,...updated}:row);
              render();el('platformStatus').textContent='已儲存商家名稱。';
            },
          });
        });settings.append(rename);
      }
      const lifecycle=actionGroup('商家狀態與移除','tenant-lifecycle-actions');
      const managerButton=document.createElement('button');managerButton.type='button';managerButton.className='secondary merchant-operator-entry';
      managerButton.dataset.merchantOperatorOpen=tenant.id;
      managerButton.append(document.createTextNode('一般管理員審核與權限'));
      const pendingBadge=document.createElement('span');pendingBadge.className='merchant-operator-pending-badge';
      pendingBadge.dataset.merchantOperatorPending='';pendingBadge.hidden=true;managerButton.append(pendingBadge);
      managerButton.addEventListener('click',()=>openMerchantOperatorReview(tenant));settings.append(managerButton);
      const rootLineButton=document.createElement('button');rootLineButton.type='button';rootLineButton.className='secondary';rootLineButton.textContent='設定 LINE 登入與通知';rootLineButton.addEventListener('click',()=>openRootLineDialog(tenant));settings.append(rootLineButton);
      if(!merchantEntry&&rootCanManageRelay&&window.RootMobilerunSettings){
        const relay=document.createElement('button');
        relay.type='button';relay.className='secondary';relay.textContent='LINE 預約轉傳設定';
        relay.addEventListener('click',()=>{
          if(!rootCanManageRelay||!workspaceAlive())return;
          const current=state.tenants.find(row=>row.id===tenant.id);
          if(current)window.RootMobilerunSettings.open(el('rootMerchantRelayDialog'),request,current);
        });
        settings.append(relay);
      }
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
      setup.textContent=tenant.status==='suspended'?'已停用；管理員與用戶均不可使用。':tenant.notStarted?'尚未到使用開始時間':tenant.expired?'使用期限已到；請由總管理員調整期限，延長後須重新登入。':onboarding?.adminReady?'已核准功能已開通，管理員可設定業務內容並分享專屬用戶連結。'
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
      ?'無法取得正確的安全連線網址（HTTPS），請重新整理或檢查平台設定，目前不能儲存'+loadError+'。'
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
  let exactReference=null;
  function selectedStart(){
    return expiryTerm.fromTaipeiInput(el('expiryStartedAt').value,expiryTenant.startsAt||expiryTenant.createdAt);
  }
  function selectedExpiry(){
    const start=selectedStart();
    if(expiryMode()==='unlimited')return null;
    if(expiryMode()==='exact'&&el('expiryAt').value<=el('expiryStartedAt').value)throw new RangeError('INVALID_EXPIRY');
    const end=expiryMode()==='term'?expiryTerm.termExpiry(start,el('expiryDays').valueAsNumber)
      :expiryTerm.fromTaipeiInput(el('expiryAt').value,exactReference);
    if(Date.parse(end)<=Date.parse(start))throw new RangeError('INVALID_EXPIRY');
    expiryTerm.toTaipeiInput(end);
    return end;
  }
  function updateExpiryPreview(){
    const mode=expiryMode();
    el('expiryTermFields').hidden=el('expiryDaysHint').hidden=mode!=='term';
    el('expiryExactFields').hidden=el('expiryAdjust').hidden=mode!=='exact';
    el('expiryDays').disabled=mode!=='term';el('expiryDays').required=mode==='term';
    el('expiryAt').disabled=el('expiryDelta').disabled=mode!=='exact';el('expiryAt').required=mode==='exact';
    let value;
    try{value=selectedExpiry();}
    catch{el('expiryComputedAt').textContent='請填寫有效期限';el('expiryRemainingDays').textContent='—';return;}
    const remaining=expiryTerm.remainingDays(value,Math.max(Date.now(),Date.parse(selectedStart())));
    el('expiryComputedAt').textContent=value?expiryTerm.taipeiDateTime(value)+'（台灣時間）':'無到期日';
    el('expiryRemainingDays').textContent=remaining===null?'無期限':remaining===0?'已到期':'剩餘 '+remaining+' 天';
  }
  for(const [id,direction] of [['expiryAdd',1],['expirySubtract',-1]])el(id)?.addEventListener('click',()=>{
    if(expiryBusy||expiryPending||expiryMode()!=='exact')return;
    try{
      const adjusted=expiryTerm.adjustEnd(selectedStart(),expiryTerm.fromTaipeiInput(el('expiryAt').value,exactReference),el('expiryDelta').valueAsNumber,direction);
      if(expiryTerm.toTaipeiInput(adjusted)<=el('expiryStartedAt').value)throw new RangeError('INVALID_EXPIRY');
      exactReference=adjusted;
      el('expiryAt').value=expiryTerm.toTaipeiInput(exactReference);
      el('expiryDelta').value='';el('expiryMessage').textContent='已更新預覽，請儲存以套用。';
      updateExpiryPreview();
    }catch{el('expiryMessage').textContent='請填妥時間與 1 至 36500 的整數天數，調整後到期時間須晚於開始時間。';}
  });
  function openExpiryDialog(tenant){
    expiryTenant=tenant;expiryPending=null;expiryBusy=false;
    for(const input of expiryForm.querySelectorAll('input'))input.disabled=false;
    for(const button of expiryForm.querySelectorAll('button'))button.disabled=false;
    el('saveExpiry').textContent='儲存使用期限';
    el('expiryDescription').textContent=tenant.name+' · '+tenant.slug;
    const start=tenant.startsAt||tenant.createdAt;
    el('expiryStartHint').textContent='開通日期：'+expiryTerm.taipeiDateTime(tenant.createdAt)+'（保留原紀錄）。以下均為台灣時間 UTC+8。';
    el('expiryStartedAt').value=expiryTerm.toTaipeiInput(start);
    const days=expiryTerm.termDays(start,tenant.expiresAt);
    el('expiryDays').value=days||30;
    exactReference=tenant.expiresAt;
    el('expiryAt').value=exactReference?expiryTerm.toTaipeiInput(exactReference):'';
    el('expiryDelta').value='';
    const mode=!tenant.expiresAt?'unlimited':days&&tenant.expiryMode!=='exact'?'term':'exact';
    expiryForm.querySelector('input[name="expiryMode"][value="'+mode+'"]').checked=true;
    el('expiryMessage').textContent='';updateExpiryPreview();expiryDialog.showModal();
  }
  expiryForm.querySelectorAll('input[name="expiryMode"]').forEach(input=>input.addEventListener('change',()=>{if(!expiryBusy&&!expiryPending){el('expiryMessage').textContent='';updateExpiryPreview();}}));
  for(const id of ['expiryStartedAt','expiryDays','expiryAt','expiryDelta'])el(id)?.addEventListener('input',()=>{if(!expiryBusy&&!expiryPending){el('expiryMessage').textContent='';updateExpiryPreview();}});
  expiryForm.addEventListener('submit',async event=>{
    event.preventDefault();if(expiryBusy||!expiryTenant)return;
    if(!expiryPending){
      if(!expiryForm.reportValidity())return;
      let expiresAt;
      if(expiryMode()==='exact'&&el('expiryDelta').value){el('expiryMessage').textContent='請先按增加或扣除，或清空調整天數。';return;}
      try{expiresAt=selectedExpiry();}
      catch{el('expiryMessage').textContent='請填寫開始時間、正整數天數或晚於開始的到期時間。';return;}
      if(!window.confirm('更新「'+expiryTenant.name+'」的使用期限？開始時間為 '+expiryTerm.taipeiDateTime(selectedStart())+'。'+(expiresAt?' 到期即停止管理員與用戶存取。':' 將設定為無到期日。')))return;
      expiryPending={tenantId:expiryTenant.id,expectedVersion:expiryTenant.version,requestId:crypto.randomUUID(),expiresAt};
      expiryPending.startsAt=selectedStart();
      expiryPending.expiryMode=expiryMode();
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
  let applicationRemovalBusy=false,ownerApplicationRevision=0,ownerAccountRead=null;
  const uncertainRemovals=new Map();
  function clearPrivateMerchant(){
    window.MerchantNameEditor?.unmount(el('merchantNameWorkspaceButton'));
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
    const ready=tenant?.status==='active'&&!tenant.notStarted&&!tenant.expired&&tenant?.features?.booking===true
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
    && application.tenant?.status==='active' && !application.tenant.notStarted&&!application.tenant.expired;
  function renderCentralMerchantOptions(){
    const select=el('merchantSharedBusinessSelect');
    if(!select || !isAccount())return;
    const active=state.ownerApplications.filter(configurableMerchant);
    select.replaceChildren(new Option('請先選擇商家',''),...active.map(item=>new Option((item.tenant?.name||item.businessName)+' · '+item.slug,item.slug)));
    const available=active.some(item=>item.slug===centralMerchantSlug);
    if(centralMerchantSlug && !available){adminIdleScope?.invalidate();adminIdleScope=null;resetCentralMerchant('所選商家的管理權限已變更，已關閉設定；請重新選擇已核准的商家。');}
    select.value=available?centralMerchantSlug:'';
    if(centralMerchantTenant&&available){
      const current=active.find(item=>item.slug===centralMerchantSlug)?.tenant;
      const verified=window.BusinessLineSettings?.applyVerifiedName?.(current);
      const chosen=select.options[select.selectedIndex];
      if(chosen&&verified?.slug===centralMerchantSlug)chosen.textContent=verified.name+' · '+verified.slug;
    }
    select.disabled=!active.length;
    if(!active.length && el('merchantUnifiedLineStatus')) el('merchantUnifiedLineStatus').textContent='目前沒有可設定的商家；請先確認商家已核准且未停用。';
  }
  async function selectCentralMerchant(slug,{focus=false}={}) {
    if(!isAccount()||state.qualification?.status!=='approved')return;
    if(adminIdleScope&&!adminIdleScope.active())return;
    const option=slug ? state.ownerApplications.find(item=>item.slug===slug && configurableMerchant(item)) : null;
    if(slug && !option){adminIdleScope?.stop();adminIdleScope=null;resetCentralMerchant('此商家目前沒有設定權限，請重新選擇。');return;}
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
      adminIdleScope?.stop();adminIdleScope=null;
      resetCentralMerchant('已取消選擇商家；未儲存的草稿不會寫入任何商家。');
      try{const url=new URL(location.href);url.searchParams.delete('merchant');url.searchParams.delete('settings');history.replaceState(history.state,'',url.href);}catch{}
      return;
    }
    adminIdleScope?.stop();adminIdleScope=null;
    resetCentralMerchant();
    const epoch=centralMerchantEpoch,select=el('merchantSharedBusinessSelect');
    centralMerchantSlug=slug;select.value=slug;
    const current=()=>workspaceAlive()&&epoch===centralMerchantEpoch&&centralMerchantSlug===slug;
    const scopedRequest=(action,payload)=>request(action,payload,current);
    el('merchantUnifiedLineStatus').textContent='正在載入「'+(option.tenant?.name||option.businessName)+'」的設定…';
    if(focus)el('merchantUnifiedLineSettings')?.scrollIntoView?.({block:'start',behavior:'smooth'});
    try {
      if(window.MemberSurfaceIdle?.startAdminScope){
        const settings=await scopedRequest('platform.business.public',{business:slug});
        if(!current())return;
        const scope=await window.MemberSurfaceIdle.startAdminScope({...state.config,business:slug,portalIdleMinutes:settings.portalIdlePolicy?.admin??null},scopedRequest,()=>{if(current())showLoginGate('登入工作階段已閒置逾時。');},current);
        if(!current()){scope?.stop();return;}
        adminIdleScope=scope;
      }
      const result=await scopedRequest('platform.application.bootstrap',{business:slug});
      if(!workspaceAlive()||epoch!==centralMerchantEpoch || centralMerchantSlug!==slug)return;
      const tenant=result.tenant;
      if(!tenant||tenant.slug!==slug||result.application?.status!=='approved'||tenant.status!=='active'||tenant.notStarted||tenant.expired)
        throw Object.assign(Error('無法驗證此商家的設定權限。'),{code:'BUSINESS_FORBIDDEN'});
      centralMerchantTenant=tenant;
      const lineRoot=el('merchantCentralLineMount'),sharedRoot=el('merchantCentralSharedLineSettings');
      if(!lineRoot || !sharedRoot || !window.BusinessLineSettings?.mount)throw Error('會員端 LINE 設定元件尚未載入，請重新整理。');
      window.BusinessLineSettings.mount({root:lineRoot,sharedRoot,data:{tenant},
        request:(action,payload)=>scopedRequest(action,{...payload,business:slug}),
        onNameUpdate:updated=>{
          if(!workspaceAlive()||epoch!==centralMerchantEpoch||centralMerchantSlug!==slug||updated.id!==centralMerchantTenant?.id)return;
          el('merchantUnifiedLineStatus').textContent='目前編輯：'+updated.name+'（'+slug+'）。會員端 LINE 設定僅套用於這間商家。';
          const chosen=Array.from(select.options).find(item=>item.value===slug);
          if(chosen)chosen.textContent=updated.name+' · '+slug;
        },
        onUpdate:updated=>{
          if(!workspaceAlive()||epoch!==centralMerchantEpoch||centralMerchantSlug!==slug)return;
          centralMerchantTenant=updated;
          state.ownerApplications=state.ownerApplications.map(item=>item.slug===slug
            ? {...item,tenant:{...item.tenant,...updated}}:item);
        }});
      lineRoot.hidden=tenant.settingsPermissions?.memberLineSettings===false;
      el('merchantUnifiedLineStatus').textContent='目前編輯：'+tenant.name+'（'+slug+'）。會員端 LINE 設定僅套用於這間商家。';
      try {const url=new URL(location.href);url.searchParams.set('settings','shared');url.searchParams.set('merchant',slug);history.replaceState(history.state,'',url.href);}catch{}
    } catch(error) {
      if(!current())return;
      adminIdleScope?.stop();adminIdleScope=null;
      resetCentralMerchant('無法載入商家設定：'+error.message);
    }
  }
  el('merchantSharedBusinessSelect')?.addEventListener('change',event=>void selectCentralMerchant(event.target.value));
  function clearAccount(){
    ownerApplicationRevision++;uncertainRemovals.clear();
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
    el('qualificationStatus').textContent=qualification?.removedAt?'管理員資格已移除。如需使用，請重新申請。':qualificationLabels[qualification?.status]||'尚未申請管理員資格';
    el('qualificationReason').textContent=qualification?.reviewReason?'審核理由：'+qualification.reviewReason:'';
    const button=el('submitQualification');button.hidden=Boolean(qualification&&!['rejected'].includes(qualification.status));
    button.disabled=qualificationBusy;button.textContent=qualificationPending?'重試相同資格申請':qualification?.status==='rejected'?'重新申請管理員資格':'申請管理員資格';
    if(qualification?.status!=='approved'){
      adminIdleScope?.invalidate();adminIdleScope=null;
      state.ownerApplications=[];merchantApplicationPending=null;merchantApplicationTarget=null;uncertainRemovals.clear();
      resetCentralMerchant();el('myMerchantsWorkspace').hidden=true;el('myMerchantList').replaceChildren();el('pendingMerchantList').replaceChildren();
      el('merchantApplicationForm').reset();if(el('merchantApplicationDialog').open)el('merchantApplicationDialog').close();
      if(qualification?.status==='pending')qualificationPending=null;
    }
  }
  async function refreshAccount({afterConflict=false}={}){
    if(afterConflict){
      // A read started before a conflicting write cannot resolve its outcome.
      // Invalidate it, then share a single fresh read with any reconnect.
      const credential=state.idToken,revision=++ownerApplicationRevision;
      if(ownerAccountRead)await ownerAccountRead;
      if(!workspaceAlive()||!credential||credential!==state.idToken||revision!==ownerApplicationRevision
        ||document.hidden||navigator.onLine===false)return false;
    }
    if(ownerAccountRead)return ownerAccountRead;
    // A definitive conflict clears the pending write but keeps the form
    // locked until reconciliation. Reentry can still refresh during that wait.
    if(refreshBusy||qualificationBusy||(merchantApplicationBusy&&merchantApplicationPending))return;
    ownerAccountRead=readOwnerAccount();
    return ownerAccountRead;
  }
  async function readOwnerAccount(){
    const readGeneration=platformReentryGeneration,credential=state.idToken,revision=ownerApplicationRevision;
    const current=()=>workspaceAlive()&&readGeneration===platformReentryGeneration&&credential===state.idToken&&revision===ownerApplicationRevision;
    try{
      const {qualification}=await request('platform.qualification.bootstrap');
      if(!current())return false;
      renderQualification(qualification);
      if(qualification?.status==='approved'){
        const data=await request('platform.merchant.list');
        if(!current())return false;
        state.ownerApplications=data.applications||[];
        // Another reviewer may have removed the rejection while the owner
        // was editing a correction in a backgrounded mobile window.
        if(merchantApplicationTarget&&!merchantApplicationPending&&!state.ownerApplications.some(item=>
          item.id===merchantApplicationTarget.id&&item.status==='rejected'&&item.version===merchantApplicationTarget.version)){
          closeMerchantApplication();
          el('merchantApplicationStatus').textContent='這筆申請已更新，請查看最新清單。';
        }
        renderMyMerchants();
      }
      return true;
    }catch(error){if(current())el('platformStatus').textContent=error.message;return false;}
    finally{
      ownerAccountRead=null;
      if(readGeneration!==platformReentryGeneration&&credential===state.idToken&&!document.hidden&&navigator.onLine!==false)void refreshMine();
    }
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
      const title=document.createElement('h3');title.textContent=application.status==='approved'?(application.tenant?.name||application.businessName):application.businessName;
      const info=document.createElement('p');info.textContent=application.slug;
      const badge=document.createElement('span');badge.className='badge';
      const tenant=application.tenant;
      const ready=application.status==='approved'&&tenant?.status==='active'&&!tenant.notStarted&&!tenant.expired&&tenant.onboarding?.adminReady===true;
      badge.textContent=application.status==='pending'?'等待商家審核':application.status==='rejected'?'商家申請未通過':tenant?.status==='suspended'?'商家已停用':tenant?.notStarted?'尚未到使用開始時間':tenant?.expired?'商家使用期限已到':ready?'已核准・可管理':'已核准・等待開通';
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
        if(!tenant)actions.append(applicationRemovalButton(application,false));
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
    if(!isAccount()||state.qualification?.status!=='approved'||merchantApplicationBusy||merchantApplicationPending||applicationRemovalBusy)return;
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
    const credential=state.idToken;
    const current=()=>workspaceAlive()&&credential===state.idToken&&el('myMerchantsWorkspace')?.hidden===false;
    try{
      const data=await request('platform.merchant.submit',merchantApplicationPending,current);
      if(!current())return;
      ownerApplicationRevision++;
      state.ownerApplications=[...state.ownerApplications.filter(item=>item.id!==data.application.id),data.application];
      merchantApplicationPending=null;merchantApplicationTarget=null;merchantApplicationBusy=false;
      merchantApplicationDialog.close();resetMerchantApplication();renderMyMerchants();
      el('merchantApplicationStatus').textContent='商家申請已送出，既有商家維持原狀。';
    }catch(error){
      if(!current())return;
      if(!error.uncertain)merchantApplicationPending=null;
      if(error.status===409||error.code==='PLATFORM_APPLICATION_NOT_FOUND'){
        merchantApplicationTarget=null;await refreshAccount({afterConflict:true});
        if(!current())return;
        merchantApplicationDialog.close();
        el('merchantApplicationStatus').textContent='商家資料已更新，請重新開啟申請視窗確認。'+error.message;
      }else el('merchantApplicationMessage').textContent=error.message;
    }finally{
      merchantApplicationBusy=false;
      if(current()){
        lockMerchantApplication(Boolean(merchantApplicationPending));
        el('submitMerchantApplication').disabled=false;
        el('submitMerchantApplication').textContent=merchantApplicationPending?'重試相同商家申請':merchantApplicationTarget?'重新提交此商家':'提交商家申請';
      }
    }
  });
  function applicationRemovalButton(application,asReviewer){
    const button=document.createElement('button');
    button.type='button';button.className='secondary';button.textContent='移除申請';
    button.addEventListener('click',async()=>{
      const list=asReviewer?state.applications:state.ownerApplications;
      if(applicationRemovalBusy||reviewBusy||reviewPending||merchantApplicationBusy||merchantApplicationPending
        ||!list.includes(application)||application.status!=='rejected'||!state.idToken)return;
      if(!window.confirm('確定移除「'+application.businessName+'」（'+application.slug+'）的未通過申請嗎？\n只會從申請清單移除這一筆，保留審核紀錄。申請人可再提出新申請，其他商家及管理員資格不受影響。'))return;
      const credential=state.idToken;
      const current=()=>workspaceAlive()&&credential===state.idToken&&!el(asReviewer?'platformWorkspace':'myMerchantsWorkspace')?.hidden;
      const status=el(asReviewer?'platformStatus':'merchantApplicationStatus');
      const prior=uncertainRemovals.get(application.id);
      const payload=prior&&prior.expectedVersion===application.version?prior:{
        applicationId:application.id,slug:application.slug,expectedVersion:application.version,requestId:crypto.randomUUID()
      };
      applicationRemovalBusy=true;button.disabled=true;status.textContent='正在移除申請…';
      try{
        const data=await request(asReviewer?'platform.root.merchant-application.remove':'platform.merchant-application.remove',payload,current);
        if(!current())return;
        if(data?.removed!==true||data.id!==application.id)throw Object.assign(Error('無法確認移除結果。'),{uncertain:true});
        uncertainRemovals.delete(application.id);
        if(asReviewer){
          state.applications=state.applications.filter(item=>item.id!==application.id);
          renderMerchantReviews();
        }else{
          ownerApplicationRevision++;
          state.ownerApplications=state.ownerApplications.filter(item=>item.id!==application.id);
          renderMyMerchants();
        }
        status.textContent='已移除「'+application.businessName+'」的申請。'+(asReviewer?'申請人可重新申請。':'可選擇「新增商家申請」重新提出申請。');
        (asReviewer?el('rootSyncNow'):el('newMerchantApplication'))?.focus({preventScroll:true});
      }catch(error){
        if(!current())return;
        if(error.uncertain)uncertainRemovals.set(application.id,payload);
        else uncertainRemovals.delete(application.id);
        if(error.uncertain||error.status===404||error.status===409){
          if(asReviewer)await refreshRoot({manual:true});
          else await refreshAccount({afterConflict:true});
          if(!current())return;
          const present=(asReviewer?state.applications:state.ownerApplications).some(row=>row.id===application.id);
          if(!present)uncertainRemovals.delete(application.id);
          status.textContent=present?error.message:'申請清單已更新，這筆申請已不在清單中。';
        }else status.textContent=error.message;
      }finally{applicationRemovalBusy=false;button.disabled=false;}
    });
    return button;
  }
  function reviewButton(kind,item,decision,label){
    const button=document.createElement('button');button.type='button';button.className=decision==='approved'?'':'secondary';button.dataset.reviewDecision=decision;button.textContent=label;
    button.addEventListener('click',()=>openV2Review(kind,item,decision));return button;
  }
  function renderQualifications(){
    el('qualificationReviews').hidden=false;const list=el('qualificationList');list.replaceChildren();
    const activeReviewRows=state.qualifications.filter(item=>!item.removedAt);
    if(!activeReviewRows.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='目前沒有管理員資格申請。';list.append(empty);}
    for(const qualification of activeReviewRows){
      const card=document.createElement('article');card.className='tenant-card';card.dataset.qualificationId=qualification.id;
      const title=document.createElement('h3');title.textContent=qualification.displayName||qualification.applicantLineUserId||'LINE 管理員';
      const status=document.createElement('p');status.textContent=qualificationLabels[qualification.status]||qualification.status;
      const reason=document.createElement('p');reason.textContent=qualification.reviewReason?'審核理由：'+qualification.reviewReason:'';
      const actions=document.createElement('footer');
      if(['pending','suspended'].includes(qualification.status))actions.append(reviewButton('qualification',qualification,'approved',qualification.status==='suspended'?'恢復管理員資格':'核准資格'));
      if(qualification.status==='pending')actions.append(reviewButton('qualification',qualification,'rejected','拒絕資格'));
      if(qualification.status==='approved')actions.append(reviewButton('qualification',qualification,'suspended','停用資格'));
      if(qualification.canRemove===true&&['approved','suspended'].includes(qualification.status))
        actions.append(reviewButton('qualification',qualification,'removed','移除管理員資格'));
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
      if(application.status==='rejected'&&!application.tenant&&!application.tenantId)actions.append(applicationRemovalButton(application,true));
      card.append(title,info,reason,actions);list.append(card);
    }
  }
  function lockV2Review(locked){
    for(const node of el('v2ReviewForm').querySelectorAll('input,textarea,button'))node.disabled=locked;
  }
  function closeV2Review(){
    if(reviewSelection?.decision==='removed'){
      el('v2RemovalImpact').hidden=true;
      el('v2RemovalSummary').textContent='';
      el('v2RemovalMerchants').replaceChildren();
    }
    reviewSelection=null;reviewPending=null;
    el('reviewReason').value='';
    el('v2ReviewDialog').close();
  }
  async function refreshV2Review(selection,conflict,subsequentChange=false){
    // A failed list refresh must never turn a committed removal into a second write.
    const updated=await refresh().catch(()=>null);
    if(reviewSelection!==selection||!el('v2ReviewDialog')?.open)return;
    closeV2Review();
    const outcome=subsequentChange?'原移除操作已完成，資格已有後續異動，請查看最新狀態。':
      !conflict?'已移除管理員資格。':conflict.code==='PLATFORM_TAKEOVER_QUALIFICATION_REQUIRED'
      ?conflict.message:'資料已變更，請重新確認最新資料後再次審核。';
    el('platformStatus').textContent=outcome+(updated?'':'清單未能更新，請重新同步。');
    if(selection.decision==='removed')el('qualificationReviewsTitle').focus();
  }
  async function loadRemovalImpact(){
    const selection=reviewSelection,credential=state.idToken;
    if(selection?.decision!=='removed'||selection.loading||selection.scopeHash||reviewBusy)return;
    const current=()=>reviewSelection===selection&&credential===state.idToken&&el('v2ReviewDialog')?.open;
    const summary=el('v2RemovalSummary'),merchants=el('v2RemovalMerchants'),retry=el('retryV2Removal');
    selection.loading=true;
    if(document.activeElement===retry)el('v2ReviewTitle').focus();
    retry.hidden=true;merchants.hidden=true;
    summary.textContent='正在確認接管商家與待審申請…';
    try{
      const {item}=selection;
      const data=await request('platform.qualification.removalPreview',{qualificationId:item.id,expectedVersion:item.version},current);
      if(!current())return;
      const impact=data?.impact;
      const validText=value=>typeof value==='string'&&value.trim();
      if(!validText(impact?.ownerName)||typeof impact.createsOwnerQualification!=='boolean'
        ||!Number.isSafeInteger(impact.pendingCount)||impact.pendingCount<0
        ||typeof impact.scopeHash!=='string'||!/^[a-f0-9]{64}$/.test(impact.scopeHash)
        ||!Array.isArray(impact.merchants)||impact.merchants.some(m=>!validText(m?.name)||!validText(m.slug)))
        throw Error('無法確認移除範圍，請重新載入。');
      const count=impact.merchants.length;
      summary.textContent='總管理員「'+impact.ownerName+'」'+(count?'將接管以下 '+count+' 間商家。':'無需接管商家。')
        +(impact.pendingCount?'將一併移除 '+impact.pendingCount+' 件待審商家申請。':'待審商家申請共 0 件。')
        +(impact.createsOwnerQualification===true?'接管時將一併建立你的商家管理員資格。':'');
      for(const merchant of impact.merchants){
        const row=document.createElement('li'),slug=document.createElement('small');
        slug.textContent=merchant.slug;row.append(merchant.name,slug);merchants.append(row);
      }
      merchants.hidden=!count;
      selection.scopeHash=impact.scopeHash;
      el('confirmV2Review').disabled=false;
    }catch(error){
      if(!current())return;
      if(error.status===409){await refreshV2Review(selection,error);return;}
      summary.textContent=error.uncertain?'無法確認移除範圍，請重新載入。':error.message;
      retry.hidden=false;
    }finally{selection.loading=false;}
  }
  el('retryV2Removal')?.addEventListener('click',loadRemovalImpact);
  function openV2Review(kind,item,decision){
    if(reviewBusy||reviewPending)return;
    reviewSelection={kind,item,decision};const approvesMerchant=kind==='merchant'&&decision==='approved';
    const removing=kind==='qualification'&&decision==='removed';
    el('v2ReviewTitle').textContent=removing?'移除管理員資格':(kind==='qualification'?'管理員資格':'商家申請')+'審核';
    const target=item.businessName||item.displayName||item.applicantLineUserId||'LINE 管理員';
    el('v2ReviewDescription').textContent=removing
      ?'「'+target+'」的資格移除後須重新申請及審核。商家資料與其他商家的獨立管理員授權都會保留。'
      :target+' · '+({approved:'核准',rejected:'拒絕',suspended:'停用'}[decision]);
    el('v2ReviewGrants').hidden=!approvesMerchant;const list=el('v2ReviewFeatures');list.replaceChildren();
    if(approvesMerchant)for(const key of visibleFeatureKeys){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.dataset.v2Feature=key;label.append(input,document.createTextNode(permissionLabel(key,state.features[key])));list.append(label);}
    el('reviewReason').value='';el('reviewReason').required=decision!=='approved';el('v2ReviewMessage').textContent='';
    lockV2Review(false);el('confirmV2Review').textContent=removing?'確認移除':'確認審核';
    if(removing){el('v2RemovalImpact').hidden=false;el('confirmV2Review').disabled=true;}
    el('v2ReviewDialog').showModal();
    if(removing){el('v2ReviewTitle').focus();void loadRemovalImpact();}
    else (decision==='approved'?el('confirmV2Review'):el('reviewReason')).focus();
  }
  el('v2ReviewForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!isV2()||!reviewSelection||reviewBusy||!el('v2ReviewDialog').open)return;
    const selection=reviewSelection,{kind,item,decision}=selection;
    const removing=kind==='qualification'&&decision==='removed';
    if(removing&&!selection.scopeHash)return;
    if(!reviewPending){
      if(!el('v2ReviewForm').reportValidity())return;
      const reason=el('reviewReason').value.trim();
      if(removing&&!reason){el('v2ReviewMessage').textContent='請填寫移除理由。';el('reviewReason').focus();return;}
      if(Array.from(reason).length>500){el('v2ReviewMessage').textContent='審核理由最多 500 個字。';return;}
      reviewPending={...(kind==='qualification'?{qualificationId:item.id}:{applicationId:item.id}),expectedVersion:item.version,decision,reason,requestId:crypto.randomUUID(),
        ...(removing?{scopeHash:selection.scopeHash}:{}),
        ...(kind==='merchant'&&decision==='approved'?{features:Object.fromEntries(featureKeys.map(key=>[key,visibleFeatureKeys.includes(key) && el('v2ReviewFeatures').querySelector('[data-v2-feature="'+key+'"]').checked]))}:{})};
    }
    reviewBusy=true;lockV2Review(true);el('v2ReviewMessage').textContent='正在儲存審核結果…';
    try{
      const data=await request(removing?'platform.qualification.remove':'platform.'+kind+'.review',reviewPending);
      if(reviewSelection!==selection)return;
      // A replay returns the current row. An intervening reapplication increments
      // the version again and clears removedAt, without undoing the first write.
      const receipt=data?.qualification;
      const subsequentChange=removing && receipt?.id===item.id && Number.isSafeInteger(receipt.version)
        && receipt.version>item.version+1 && ['pending','approved','suspended','rejected'].includes(receipt.status)
        && Boolean(receipt.accessRevokedBefore);
      if(removing && !subsequentChange && (receipt?.id!==item.id || !receipt.removedAt))throw uncertainError();
      if(kind==='qualification'){state.qualifications=state.qualifications.map(item=>item.id===data.qualification.id?{...item,...data.qualification}:item);renderQualifications();}
      else{state.applications=state.applications.map(item=>item.id===data.application.id?data.application:item);await refresh();}
      if(removing){
        try{qualificationChannel?.postMessage('qualification-removed');}catch{/* Polling remains available. */}
        await refreshV2Review(selection,null,subsequentChange);return;
      }
      closeV2Review();el('platformStatus').textContent='審核結果已更新。';
    }catch(error){
      if(reviewSelection!==selection)return;
      if(!error.uncertain)reviewPending=null;
      if(error.status===409)await refreshV2Review(selection,error);
      else el('v2ReviewMessage').textContent=error.message;
    }finally{
      reviewBusy=false;lockV2Review(Boolean(reviewPending));el('confirmV2Review').disabled=false;el('confirmV2Review').textContent=reviewPending?'重試相同審核操作':reviewSelection?.decision==='removed'?'確認移除':'確認審核';
    }
  });
  el('closeV2Review')?.addEventListener('click',()=>{if(!reviewBusy&&!reviewPending)closeV2Review();});
  el('v2ReviewDialog')?.addEventListener('cancel',event=>{event.preventDefault();if(!reviewBusy&&!reviewPending)closeV2Review();});

  function rootDialogOpen(){
    return ['v2ReviewDialog','approvalDialog','tenantDialog','grantDialog','expiryDialog','rootLineDialog','merchantOperatorReview','merchantRemovalDialog','portalIdleDialog'].some(id=>el(id)?.open);
  }
  async function refresh({background=false,readGeneration=null}={}) {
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
    if(revision!==rootRevision||!state.idToken||(readGeneration!==null&&readGeneration!==platformReentryGeneration))return null;
    if(background&&(state.busy||reviewBusy||reviewPending||document.hidden||rootDialogOpen()))return null;
    rootCanEnterMerchant=data.canManageSharedFrontdesk===true;
    rootCanManageRelay=!merchantEntry&&data.canManageMobilerunRelay===true;
    const snapshot=JSON.stringify([data.tenants||[],data.applications||[],data.features||{},qualifications,rootCanEnterMerchant,rootCanManageRelay]);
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
    window.RootMobilerunSettings?.sync(state.tenants,rootCanManageRelay);
    return {...data,changed};
  }
  function rootCanRefresh(){
    return !merchantEntry&&Boolean(state.idToken)&&!el('platformWorkspace').hidden&&!document.hidden
      &&navigator.onLine!==false&&!state.busy&&!reviewBusy&&!reviewPending&&!rootDialogOpen();
  }
  async function refreshRoot({manual=false}={}){
    if(!manual&&el('merchantOperatorReview')?.open){
      // Reuse the existing foreground cadence; do not poll the global lists
      // when the root is working inside one merchant's permission editor.
      if(!state.busy&&!reviewBusy&&!reviewPending)await reconcileMerchantOperatorSettings();
      return;
    }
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
    const readGeneration=platformReentryGeneration;
    // Only an explicit click affects the button. Automatic five-second checks stay invisible.
    if(manual){
      if(button)button.disabled=true;
      if(status)status.textContent='正在同步待審申請…';
    }
    try{
      const data=await refresh({background:!manual,readGeneration});
      if(data&&status&&!rootManualQueued){
        const message=data.changed?'已同步最新管理員資格與商家申請。':'審核清單已是最新資料。';
        if(status.textContent!==message)status.textContent=message;
      }
    }catch(error){
      if(state.idToken&&status&&!rootManualQueued&&readGeneration===platformReentryGeneration)status.textContent='同步失敗：'+error.message+'；將自動再試。';
    }finally{
      rootRefreshBusy=false;
      if(rootManualQueued){
        rootManualQueued=false;
        if(rootCanRefresh())void refreshRoot({manual:true});
        else if(button)button.disabled=false;
      }else if(readGeneration!==platformReentryGeneration&&rootCanRefresh()){
        // An old allowed batch is not current authority after reconnect. Reuse
        // the existing single-flight reader once, without a new timer.
        if(manual&&button)button.disabled=false;
        void refreshRoot();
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

  // Independent root-only policy editor. It must not alter feature entitlements.
  const portalIdleDialog=el('portalIdleDialog'),portalIdleForm=el('portalIdleForm');
  let idleEdit=null,idleEditGeneration=0,idleSaving=false,idlePending=null;
  const idleInputs=()=>[...(portalIdleForm?.querySelectorAll('[data-idle-role]')||[])];
  const lockIdleEditor=(locked)=>{for(const input of idleInputs())input.disabled=locked;el('savePortalIdle').disabled=locked;};
  async function openPortalIdleDialog(tenant){
    if(merchantEntry||!portalIdleDialog||!state.idToken||idleSaving)return;
    const generation=++idleEditGeneration,credential=state.idToken;
    idleEdit=null;idlePending=null;portalIdleForm.reset();lockIdleEditor(true);
    el('portalIdleMerchant').textContent=tenant.name+' · '+tenant.slug;
    el('portalIdleMessage').textContent='正在讀取商家閒置設定…';
    if(!portalIdleDialog.open)portalIdleDialog.showModal();
    try{
      const data=await request('platform.root.portal-idle.get',{tenantId:tenant.id});
      if(generation!==idleEditGeneration||credential!==state.idToken||!portalIdleDialog.open)return;
      idleEdit={tenantId:tenant.id,version:data.version};
      for(const input of idleInputs()){const value=data.policy?.[input.dataset.idleRole];input.value=value==null?'':String(value);}
      el('portalIdleMessage').textContent='';lockIdleEditor(false);
    }catch(error){if(generation===idleEditGeneration&&portalIdleDialog.open)el('portalIdleMessage').textContent=error.message;}
  }
  portalIdleForm?.addEventListener('submit',async event=>{
    event.preventDefault();if(!idleEdit||idleSaving||merchantEntry||!state.idToken)return;
    if(!idlePending){
      if(!portalIdleForm.reportValidity())return;
      const policy=Object.fromEntries(idleInputs().map(input=>[input.dataset.idleRole,input.value.trim()===''?null:Number(input.value)]));
      idlePending={tenantId:idleEdit.tenantId,expectedVersion:idleEdit.version,policy,requestId:crypto.randomUUID()};
    }
    const generation=idleEditGeneration,credential=state.idToken;
    idleSaving=true;lockIdleEditor(true);el('closePortalIdle').disabled=true;
    el('portalIdleMessage').textContent='正在儲存…';
    try{
      await request('platform.root.portal-idle.save',idlePending);
      if(generation!==idleEditGeneration||credential!==state.idToken||!portalIdleDialog.open)return;
      portalIdleDialog.close();el('platformStatus').textContent='已儲存商家閒置下線設定。';
    }catch(error){
      if(generation!==idleEditGeneration||credential!==state.idToken||!portalIdleDialog.open)return;
      el('portalIdleMessage').textContent=error.message;
      if(!error.uncertain)idlePending=null;
      if(idlePending){el('savePortalIdle').disabled=false;el('savePortalIdle').textContent='重試相同儲存操作';}
      else lockIdleEditor(false);
    }finally{idleSaving=false;el('closePortalIdle').disabled=false;}
  });
  el('closePortalIdle')?.addEventListener('click',()=>{if(!idleSaving)portalIdleDialog.close();});
  portalIdleDialog?.addEventListener('cancel',event=>{if(idleSaving)event.preventDefault();});
  portalIdleDialog?.addEventListener('close',()=>{idleEditGeneration++;idleEdit=null;idlePending=null;el('savePortalIdle').textContent='儲存';});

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
      row(label,status?.adminReady?'管理功能已開放。'+(feature?.missing.length?'自有 LINE 入口尚缺：'+feature.missing.map(name=>lineLabels[name]||name).join('、'):'可使用下方專屬入口。'):!feature?'等待系統確認設定。':feature.missing.length?'尚缺：'+feature.missing.map(name=>lineLabels[name]||name).join('、')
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
        onUpdate:updated=>{state.merchant=updated;state.mineSignature=JSON.stringify(['approved',updated.version,updated.status,updated.expired,updated.notStarted,updated.settingsPermissions]);renderChecklist(updated);},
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
    state.mineSignature=JSON.stringify([data.application?.status,data.tenant?.version,data.tenant?.status,data.tenant?.expired,data.tenant?.notStarted,data.tenant?.settingsPermissions]);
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
    if(!data.tenant||(data.tenant.status==='suspended'||data.tenant.notStarted||data.tenant.expired))for(const key of ['channelAccessToken','channelSecret'])merchantForm.elements.namedItem(key).value='';
    if(isV2()&&selectedBusiness){el('onboardingJourney').hidden=true;}else renderJourney(application,data.tenant);
    el('applicationWorkspace').hidden=isV2()&&Boolean(selectedBusiness);
    el('applicationForm').hidden=Boolean(application&&application.status!=='rejected');
    const progress=el('applicationProgress');
    progress.hidden=!application;
    progress.textContent=application?('申請商家：'+application.businessName+' · '+
      ({pending:'等待總管理員審核',approved:'審核通過',rejected:'申請未通過，可重新提交'}[application.status]||'狀態待確認')):'';
    el('merchantWorkspace').hidden=application?.status!=='approved'||!data.tenant||(data.tenant.status==='suspended'||data.tenant.notStarted||data.tenant.expired);
    if((data.tenant?.status==='suspended'||data.tenant?.notStarted||data.tenant?.expired))progress.textContent=data.tenant?.notStarted?'尚未到使用開始時間。':data.tenant?.expired?'使用期限已到，請聯絡總管理員。':'此管理員已停用，請聯絡總管理員。';
    if(el('applicationNextStep'))el('applicationNextStep').textContent=data.tenant?.notStarted?'開始後依原權限自動開放。':(data.tenant?.status==='suspended'||data.tenant?.notStarted||data.tenant?.expired)?'請聯絡總管理員確認停用原因。'
      :application?.status==='pending'?'下一步由總管理員審核並勾選開放功能。你現在不必填 LINE 資料；請保留此入口，審核結果會在本頁更新。申請時間：'+new Date(application.requestedAt).toLocaleString('zh-TW')
      :application?.status==='approved'?(data.tenant?.onboarding?.adminReady?'審核已通過，管理功能與專屬用戶端已開放。請進入管理功能儲存業務設定，並分享下方用戶連結。':'審核已通過。正在確認業務空間，請重新檢查進度。')
      :application?.status==='rejected'?'請確認商家資料後重新提交；如需了解原因，請聯絡總管理員。':'填寫商家資料並提交，由總管理員審核。';
    if(isV2()&&(!data.tenant||data.application?.status!=='approved'||data.tenant.status==='suspended'||data.tenant.notStarted||data.tenant.expired)){clearPrivateMerchant();return;}
    if(!data.tenant)return;
    const tenant=data.tenant;
    if(isV2()&&selectedBusiness&&selectedBusiness===tenant.slug&&state.idToken){
      const token=state.idToken;
      window.MerchantNameEditor?.connect({button:el('merchantNameWorkspaceButton'),key:token+':'+tenant.slug,
        scope:tenant.slug,request,valid:()=>workspaceAlive()&&state.idToken===token&&state.merchant?.slug===tenant.slug,
        onSaved:updated=>{
          window.BusinessLineSettings?.applyVerifiedName?.(updated);
          if(el('merchantInfo'))el('merchantInfo').textContent=updated.name+' · '+updated.slug+' · '+
            (state.merchant?.credentialsConfigured?'LINE 憑證已保存':'尚未設定 LINE 憑證');
          void refreshMine();
        }});
    }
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
      &&tenant.status==='active'&&!tenant.notStarted&&!tenant.expired;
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
      state.mineSignature=JSON.stringify(['approved',tenant.version,tenant.status,tenant.expired,tenant.notStarted,state.merchant.settingsPermissions]);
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
    const readGeneration=platformReentryGeneration,credential=state.idToken;
    const current=()=>workspaceAlive()&&readGeneration===platformReentryGeneration&&credential===state.idToken;
    try {
      const data=await request('platform.application.bootstrap');
      if(!current())return;
      const signature=JSON.stringify([data.application?.status,data.tenant?.version,data.tenant?.status,data.tenant?.expired,data.tenant?.notStarted,data.tenant?.settingsPermissions]);
      const accessChanged=data.application?.status!=='approved'||(data.tenant?.status==='suspended'||data.tenant?.notStarted||data.tenant?.expired)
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
    }catch(error){if(current())el('platformStatus').textContent=error.message;}
    finally{
      refreshBusy=false;
      if(readGeneration!==platformReentryGeneration&&credential===state.idToken&&!document.hidden&&navigator.onLine!==false)void refreshMine();
    }
  }
  el('refreshApplication')?.addEventListener('click',()=>void refreshMine());
  el('reloadMerchantSettings')?.addEventListener('click',()=>{
    if(latestMine&&window.confirm('捨棄尚未儲存的設定，載入最新版本？')){renderMine(latestMine);void syncAssignedAdminLine();}
  });
  // Other tabs receive no identity or permissions. Reuse the authenticated
  // foreground read and its draft guards, with polling as a fallback.
  let qualificationChannel=null;
  function stopQualificationSync(){
    qualificationChannel?.close();qualificationChannel=null;
  }
  function startQualificationSync(){
    if(!isV2()||qualificationChannel||!window.BroadcastChannel)return;
    try{
      const channel=new BroadcastChannel('platform-admin-access-v1');
      qualificationChannel=channel;
      channel.onmessage=event=>{
        if(channel!==qualificationChannel||event.data!=='qualification-removed'||!workspaceAlive()
          ||!state.idToken||document.hidden||navigator.onLine===false)return;
        platformReentryGeneration++;
        if(merchantEntry)void refreshMine();else void refreshRoot();
      };
    }catch{stopQualificationSync();}
  }
  let restorePaused=false;
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){platformReentryGeneration++;return;}
    restorePaused=false;
    if(cachedReturn){restoreWorkspace();return;}
    if(merchantEntry)void refreshMine();else void refreshRoot();
  });
  window.addEventListener('offline',()=>{platformReentryGeneration++;});
  window.addEventListener('online',()=>{
    if(document.hidden)return;
    if(cachedReturn){if(!restorePaused)restoreWorkspace();return;}
    if(merchantEntry)void refreshMine();else void refreshRoot();
  });
  window.addEventListener('blur',()=>{if(cachedReturn)restorePaused=true;});
  window.addEventListener('focus',()=>{
    restorePaused=false;
    if(cachedReturn){restoreWorkspace();return;}
    if(!merchantEntry&&!document.hidden)void refreshRoot();
  });
  window.addEventListener('pagehide',event=>{
    stopQualificationSync();
    cachedReturn=false;restorePaused=false;
    if(refreshTimer)clearInterval(refreshTimer);
    if(event.persisted){
      platformReentryGeneration++;
      showLoginGate('正在重新確認 LINE 身分…');
    }
  });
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
        if(selectedBusiness&&window.MemberSurfaceIdle?.startAdminScope)adminIdleScope=await window.MemberSurfaceIdle.startAdminScope({...state.config,business:selectedBusiness},request,()=>showLoginGate('登入工作階段已閒置逾時。'));
        // A verified LINE visit is not consent to apply; only the form submits a review request.
        let data;
        if(isAccount()){data={accountLoaded:await refreshAccount()};}
        else{data=await request('platform.application.bootstrap');renderMine(data);if(typeof syncAssignedAdminLine==='function')void syncAssignedAdminLine();}
        clearLoginGate();
        if(isV2()&&selectedBusiness&&el('backToMyMerchants'))el('backToMyMerchants').hidden=false;
        // Clear only after LINE and server verification have both succeeded.
        try { window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY); } catch {}
        if(data.accountLoaded!==false)el('platformStatus').textContent=data.profile?.displayName?'管理員 '+data.profile.displayName+'，已登入。':'已確認 LINE 身分。';
        startQualificationSync();
        if(refreshTimer)clearInterval(refreshTimer);
        refreshTimer=setInterval(()=>{if(!document.hidden)void refreshMine();},15000);
        return;
      }
      if(rootWorkbenchSurface!==null){
        clearLoginGate();
        el('platformStatus').textContent='正在確認總管理員與商家工作台權限…';
        await openNativeMerchant(rootWorkbenchSurface,rootWorkbenchSlug,{replace:true,prepareTechnicians:rootWorkbenchPrepare,prepareFeatures:rootWorkbenchFeaturePreparation});
        try{window.sessionStorage.removeItem(AUTO_LOGIN_ATTEMPT_KEY);}catch{}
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
      startQualificationSync();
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
