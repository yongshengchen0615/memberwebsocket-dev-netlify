(() => {
 'use strict';
 const panels={membership:'members',points:'cards',events:'events',calendar:'calendar',booking:'booking'};
 const lineFeatures=['membership','points','events','calendar','booking'];
 const nativeGrantPresets=data=>data?.authorization==='platform-root'&&Boolean(window.NativeAdminWorkbench);
 // A verified root merchant workbench can manage the existing configuration
 // even when a merchant has not activated a public module. Keep the real
 // enabled flags for transactional actions and show status separately.
 const rootMerchantManagement=data=>nativeGrantPresets(data)&&Boolean(data?.business?.slug)&&
  (window.NativeAdminWorkbench?.getSession?.()?.config?.business===data.business.slug||
   window.NativeAdminWorkbench?.isPreparingFeatures?.()===true);
 const preparingFeatures=data=>rootMerchantManagement(data);
 const nativeTermsInMemberTab=data=>rootMerchantManagement(data)&&window.NativeAdminWorkbench?.isPreparingFeatures?.()!==true;
 const normalRootTechnicianDraft=data=>rootMerchantManagement(data)&&data.configurableFeatures?.booking===true&&
  window.NativeAdminWorkbench?.isPreparingFeatures?.()!==true&&window.NativeAdminWorkbench?.isPreparingTechnicianSchedule?.()!==true&&
  (data.features?.booking!==true||data.features?.technician===false);
 const canOpenMemberWorkspace=data=>canConfigureNative('membership',data)||nativeTermsInMemberTab(data);
 const canManagePresets=data=>nativeGrantPresets(data)&&(data.features?.membership===true||preparingFeatures(data));
 function canUseMemberAction(action,data=latest){
  if(data?.authorization==='platform-root'||window.NativeAdminWorkbench)
   return nativeGrantPresets(data)&&((action==='grantPresets'&&canManagePresets(data))||(['status','remove','forceLogout','manualGrant'].includes(action)&&data.features?.membership===true));
  if(data?.features?.membership===false)return false;
  const scoped=data?.operatorCapabilities?.memberActions;
  if(scoped)return scoped[action]===true;
  // Older responses do not publish these capabilities. Preserve existing
  // UI entry points, never add member actions to a read-restricted roster.
  return true;
 }
 const canConfigureNative=(feature,data)=>preparingFeatures(data)&&data.configurableFeatures?.[feature]===true;
 const closedActivityDefinitions=data=>canConfigureNative('activityDefinitions',data)&&data.features?.calendar!==true;
 const closedEventDefinitions=data=>canConfigureNative('eventDefinitions',data)&&data.features?.events!==true;
 const deferredOfferCalendar=data=>nativeGrantPresets(data)&&data.features?.events===true&&data.features?.calendar!==true;
 const canUseNativeTicketVisibility=data=>nativeGrantPresets(data)
  && data.entitlements?.membershipTierEnabled!==false
  && (data.features?.events===true||canConfigureNative('events',data));
 let latest=null,grantSignature='',technicianScope='',technicianAllowed=false,sharedTerms=null;
 let reviewBadgeCount=null,reviewBadgeSession=null,reviewBadgeObservedAt=0,pendingNativeBadge=null;
 let usageBusiness='',usageObservedAt=0;
 const usageDate=new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});
 function clearMerchantUsage(){
  document.querySelector('[data-merchant-usage-summary]')?.remove();usageBusiness='';usageObservedAt=Date.now();
 }
 function renderMerchantUsage(business,usage,observedAt=Date.now()){
  if(!business||business!==latest?.business?.slug)return;
  const sessionBusiness=window.MemberAdminSession?.get()?.config?.business;
  if(sessionBusiness&&sessionBusiness!==business){clearMerchantUsage();return;}
  if(usageBusiness!==business){clearMerchantUsage();usageBusiness=business;usageObservedAt=0;}
  if(observedAt<usageObservedAt)return;
  usageObservedAt=observedAt;
  const container=document.getElementById('businessWorkspaceStatus')?.querySelector('span');
  let summary=container?.querySelector('[data-merchant-usage-summary]');
  if(!container||!usage||!Object.hasOwn(usage,'expiresAt')){summary?.remove();return;}
  const expires=usage.expiresAt===null?null:new Date(usage.expiresAt);
  let text='使用期限：'+(expires===null?'無期限':Number.isFinite(+expires)?usageDate.format(expires):'目前無法確認');
  const start=Date.parse(usage.startsAt);
  if(Number.isFinite(start)){
   text='開始時間：'+usageDate.format(new Date(start))+'｜'+text;
   if(expires!==null&&Number.isFinite(+expires)){
    const days=Math.max(0,Math.ceil((+expires-Math.max(Date.now(),start))/86400000));
    text+=days?'｜剩餘 '+days+' 天':'｜已到期';
   }
  }
  const quota=usage.forwardingQuota;
  if(quota?.unlimited===true)text+='｜可轉傳點數：不限';
  else if(quota?.unlimited===false&&Number.isSafeInteger(quota.available)&&quota.available>=0)
   text+=`｜可轉傳點數：剩 ${quota.available} 點`+(Number.isSafeInteger(quota.reserved)&&quota.reserved>0?`（保留 ${quota.reserved} 點）`:'');
  if(!summary){summary=document.createElement('small');summary.dataset.merchantUsageSummary='true';container.append(summary);}
  if(summary.textContent!==text)summary.textContent=text;
 }

 function reviewBadgeAllowed(data,session) {
  return Boolean(session?.idToken && session.config?.business===data?.business?.slug
   && data?.features?.booking===true && data.features.technician!==false
   && (data.operatorCapabilities?.technicianReview===true
    || (data.authorization==='platform-root'&&data.operatorCapabilities?.technicianReview!==false)));
 }
 function renderReviewBadge() {
  const tab=document.getElementById('technicianTab'),badge=tab?.querySelector('.booking-nav-count');
  if(!badge)return;
  const count=reviewBadgeCount;
  const visible=Number.isSafeInteger(count)&&count>0&&reviewBadgeAllowed(latest,reviewBadgeSession);
  const label=visible?'技師，'+count+' 筆技師申請待審核':null;
  if(badge.textContent!==(visible?String(count):''))badge.textContent=visible?String(count):'';
  badge.hidden=!visible;
  if(label)tab.setAttribute('aria-label',label);
  else tab.removeAttribute('aria-label');
 }
 function syncReviewBadgeSession(data) {
  const session=window.MemberAdminSession?.get();
  if(reviewBadgeSession!==session||!reviewBadgeAllowed(data,session)){
   reviewBadgeSession=session;reviewBadgeCount=null;reviewBadgeObservedAt=0;
  }
 }
 function observeTechnicianReviewCount(count, observedAt=Date.now()) {
  syncReviewBadgeSession(latest);
  if(!reviewBadgeAllowed(latest,reviewBadgeSession)||observedAt<reviewBadgeObservedAt)return;
  reviewBadgeObservedAt=observedAt;
  reviewBadgeCount=Number.isSafeInteger(count)&&count>=0?count:null;
  renderReviewBadge();
 }
 // Keep each optional integration with the modules it actually consumes.
 // CSS/inert do not reset forms or overwrite the module's own disabled state.
 const integrations=[
  ['#memberCount','membership','div'],
  ['#activeMemberCount','membership','div'],
  ['#activeCardCount','points','div'],
  ['#todayEntryCount','points','div'],
  ['#activeEventTicketCount','events','div'],
  ['#grantStampsEnabled','points','fieldset'],
  ['#grantServiceTimeEnabled','membership','fieldset'],
  ['#grantMode option[value="services"]','membership points booking'],
  ['#grantServiceFields','membership points booking'],
  ['#eventTicketCalendarControls','events calendar'],
  ['#fixedTicketCalendarEnabled','events calendar','.fixed-ticket-calendar-controls'],
  ['#fixedTicketCalendarSummary','events calendar'],
  ['#eventTicketRequiredServiceIds','events booking','fieldset'],
  ['[data-reward-service-rule]','points booking'],
  ['[data-type-reward-enabled]','booking points','label'],
  ['[data-type-reward-fields]','booking points'],
  ['[data-record-filter="pointCards"]','membership points'],
  ['[data-record-filter="eventTickets"]','membership events'],
  ['[data-record-filter="calendar"]','membership calendar'],
  ['[data-record-filter="bookings"]','membership booking'],
  ['[data-record-filter="testAutomation"]','membership testing'],
  ['[data-record-summary-filter="pointCards"]','membership points'],
  ['[data-record-summary-filter="eventTickets"]','membership events'],
  ['[data-record-summary-filter="calendar"]','membership calendar'],
  ['[data-record-summary-filter="bookings"]','membership booking'],
  ['[data-record-summary-filter="testAutomation"]','membership testing'],
  ['#ticketVisibilitySettings','points events'],
  ['[data-booking-benefits-action]','booking points|events'],
  ['#memberModal,#memberRecordsModal,#grantModal','membership'],
  ['#messagePresetModal','membership'],
  ['#cardEditorModal,#ticketEditorModal','points'],
  ['#eventTicketEditorModal','events'],
  ['#copySettings-event','events'],
  ['#calendarEditorModal','calendar'],
  ['#eventTicketCalendarInfoModal','events calendar'],
  ['#bookingAdminCrudModal,#bookingAdminTechnicianModal,#accessibleAdminModal,#accessibleAdminRecordModal','booking'],
  ['#bookingAdminPrimaryRewardHint','booking membership points'],
  ['#accessibleAdminBenefitFields,#accessibleAdminRecordBenefits','booking points|events','fieldset,section'],
  ['#accessibleAdminPointSummary','booking points'],
 ];
 function gate(node,required){
  const sameCopyMode=node.id!=='settingsCopyModal'||required!=='events'||
   (node.dataset.offerCopyDraft==='true')===closedEventDefinitions(latest);
  const allowed=sameCopyMode&&((node.id==='messagePresetModal'&&canManagePresets(latest))
   || (node.id==='bookingAdminTechnicianModal'&&node.dataset.rootTechnicianDraft==='true'&&canConfigureNative('booking',latest))
   || (['cardEditorModal','ticketEditorModal'].includes(node.id)&&canConfigureNative('points',latest))
   || (node.id==='calendarEditorModal'&&closedActivityDefinitions(latest))
   || (['eventTicketEditorModal','eventTicketCalendarControls','fixedTicketCalendarSummary','copySettings-event'].includes(node.id)&&closedEventDefinitions(latest))
   || (['eventTicketCalendarControls','fixedTicketCalendarSummary'].includes(node.id)&&deferredOfferCalendar(latest))
   || (node.id==='settingsCopyModal'&&node.dataset.offerCopyDraft==='true'&&closedEventDefinitions(latest))
   || (node.classList.contains('fixed-ticket-calendar-controls')&&(closedEventDefinitions(latest)||deferredOfferCalendar(latest)))
   || (required==='events booking'&&node.matches('fieldset.ticket-booking-service-rule')
      && latest.features?.events===true&&latest.operatorCapabilities?.offerRules?.events?.groups?.includes('services'))
   || (node.id==='ticketVisibilitySettings'&&canUseNativeTicketVisibility(latest))
   || (node.id==='bookingAdminCrudModal'&&['type','service-create','service-draft'].includes(node.dataset.bookingSettingsForm)&&canConfigureNative('booking',latest))
   || required.split(' ').every(group=>group.split('|').some(feature=>latest.features?.[feature]===true)));
  if(!allowed&&node.matches('[role="dialog"],.modal,.booking-admin-modal')&&!node.hidden&&!node.classList.contains('hidden')){
   // Run the owner's cleanup (focus/scroll/handlers) before making it inert.
   node.dispatchEvent(new CustomEvent('business-access-revoked',{bubbles:true}));
   if(!node.classList.contains('hidden'))node.querySelector('.close-button,.booking-admin-modal-close,#closeEventTicketCalendarInfoButton,#settingsCopyCancel')?.click();
   node.classList.add('hidden');
  }
  node.dataset.businessAllowed=String(allowed);node.inert=!allowed;
  if(node.tagName==='OPTION'){
   node.hidden=!allowed;node.disabled=!allowed;
   if(!allowed&&node.selected)node.parentElement.value='manual';
  }
 }
 function applyIntegrations(){
  if(typeof document==='undefined'||!document)return;
  // Retired event-bonus controls must not survive older or dynamically mounted markup.
  document.getElementById('calendarBonusPointsControls')?.remove();
  if(!latest)return;
  for(const [selector,required,container]of integrations)for(const match of document.querySelectorAll(selector)){
   const node=container?match.closest(container):match;if(!node)continue;
   gate(node,required);
  }
  for(const node of document.querySelectorAll('[data-business-requires]'))gate(node,node.dataset.businessRequires);
  const selected=document.querySelector('[data-record-filter][aria-selected="true"][data-business-allowed="false"]');
  if(selected)document.querySelector('[data-record-filter="all"]')?.click();
 }
 function selectTab(tab) {
  const panel=document.getElementById(tab?.getAttribute('aria-controls'));
  if(!tab||!panel||tab.disabled)return;
  for(const other of document.querySelectorAll('#adminView .surface-nav [role="tab"]'))other.setAttribute('aria-selected',String(other===tab));
  for(const surface of document.querySelectorAll('#adminView [role="tabpanel"].panel')){
   const selected=surface===panel;surface.hidden=!selected;surface.classList.toggle('hidden',!selected);
  }
 }
 function selectLineTab(){selectTab(document.getElementById('lineSettingsTab'));}
 function permitsTechnicianOperations(data=latest){
  const selected=window.BusinessContext?.slug||window.MemberAdminSession?.get()?.config?.business;
  return Boolean(data?.features?.booking===true&&data.features.technician!==false&&
    data.business?.slug&&(!selected||data.business.slug===selected));
 }
 function canEditTechnicianParameters(data=latest){
  return permitsTechnicianOperations(data) && (data.operatorCapabilities?.technicianParameters===true ||
   (data.authorization==='platform-root'&&Boolean(window.NativeAdminWorkbench)));
 }
 function canManageTechnicianRoster(data=latest){
  if(!data?.business?.slug&&!window.BusinessContext?.slug)
   return data?.operatorCapabilities?.technicianRoster!==false;
  if(!permitsTechnicianOperations(data))return false;
  return data.authorization==='platform-root'&&window.NativeAdminWorkbench
   ? data.operatorCapabilities?.technicianRoster!==false
   : data.operatorCapabilities?.technicianRoster===true;
 }
 function revokeTechnicianScope() {
  if(!technicianScope)return;
  const root=document.getElementById('technicianReviewRoot');
  const business=technicianScope;
  technicianScope='';
  window.dispatchEvent(new CustomEvent('booking-admin:technicians-revoke',{detail:{root,business}}));
 }
 function syncTechnicianScope(data) {
  const tab=document.getElementById('technicianTab'),panel=document.getElementById('technicianPanel');
  const session=window.MemberAdminSession?.get();
  const candidate=data?.business?.slug||'';
  const hasBooking=data ? data.features?.booking===true : Boolean(session?.idToken&&session.config?.grantedFeatures?.booking!==false);
  const validMerchant=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(candidate);
  const closedCatalog=!hasBooking&&validMerchant&&canConfigureNative('booking',data);
  const scope=hasBooking&&data?.features?.technician!==false&&validMerchant?candidate:'';
  const legacy=hasBooking&&!candidate&&!session?.config?.business&&!window.BusinessContext?.slug;
  if(technicianScope!==scope)revokeTechnicianScope();
  technicianScope=scope;technicianAllowed=Boolean(scope||legacy||closedCatalog||(hasBooking&&data?.features?.technician===false&&candidate));
  const catalogOnly=closedCatalog||data?.features?.technician===false;
  const normalDraft=normalRootTechnicianDraft(data);
  const tabLabel=tab?.querySelector('[data-technician-tab-label]')||tab;
  const label=rootMerchantManagement(data)&&catalogOnly?'技師（未啟用）':catalogOnly?'預約項目':'技師';
  if(tabLabel&&tabLabel.textContent!==label)tabLabel.textContent=label;
  const heading=document.getElementById('technicianHeading');
  if(heading)heading.textContent=catalogOnly&&!normalDraft?'預約項目':'技師';
  const intro=document.getElementById('technicianIntro');
  if(intro)intro.textContent=normalDraft?'管理技師名冊與可服務的預約項目。技師及預約功能開通後才套用預存設定。':closedCatalog?'可先設定預約項目類型，開通後才套用。':catalogOnly?'管理預約項目與類型。技師功能由總管理員開通。':'查看技師申請與審核，管理技師名冊和可服務的預約項目。';
  const review=document.getElementById('technicianReviewRoot');
  if(review)review.hidden=catalogOnly;
  if(catalogOnly){
   const editor=document.getElementById('bookingAdminTechnicianModal');
   if(editor&&editor.dataset.rootTechnicianDraft!=='true'&&!editor.classList.contains('hidden'))editor.querySelector('.booking-admin-modal-close')?.click();
  }
  const roster=document.getElementById('technicianRosterRoot');
  if(roster){roster.dataset.catalogOnly=String(catalogOnly);roster.dataset.rootDraftRoster=String(normalDraft);}
  const rosterTab=document.getElementById('bookingAdminTechniciansSubtab');
  if(rosterTab){
   rosterTab.hidden=catalogOnly&&!normalDraft;rosterTab.disabled=catalogOnly&&!normalDraft;
   if(rosterTab.disabled&&rosterTab.getAttribute('aria-selected')==='true')document.getElementById('bookingAdminServicesSubtab')?.click();
  }
  if(tab){tab.hidden=!technicianAllowed;tab.disabled=!technicianAllowed;tab.dataset.businessAllowed=String(technicianAllowed);}
  if(!technicianAllowed&&panel){panel.hidden=true;panel.classList.add('hidden');}
  const notice=document.getElementById('technicianReviewRequiresMerchant');
  if(notice)notice.hidden=!legacy;
 }
 function openTechnicianReview() {
  const root=document.getElementById('technicianReviewRoot');
  const tab=document.getElementById('technicianTab');
  if(!technicianScope||!root||tab?.disabled!==false||tab.getAttribute('aria-selected')!=='true')return;
  const session=window.MemberAdminSession?.get();
  if(session?.config?.business!==technicianScope)return;
  window.dispatchEvent(new CustomEvent('booking-admin:technicians-open',{detail:{root,business:technicianScope}}));
 }
 function selectTechnicianTab(){
  const tab=document.getElementById('technicianTab');
  if(tab?.disabled!==false)return;
  selectTab(tab);
  openTechnicianReview();
  if(window.BusinessWorkspace?.allows('booking')!==false)window.dispatchEvent(new Event('member-admin:technician-calendar-opened'));
 }


 const canConfigureMembershipSetting=(key,data=latest)=>data?.authorization==='platform-root'
  ||data?.operatorCapabilities?.membershipSettings?.[key]!==false;

 function syncSharedTerms(status,data){
  const needed=!nativeTermsInMemberTab(data)&&canConfigureMembershipSetting('terms',data)&&data.features?.membership!==true
    && (preparingFeatures(data)||['points','events','calendar','booking'].some(key=>data.features?.[key]===true));
  if(sharedTerms && (!needed || sharedTerms.business!==data.business?.slug)){
   const {marker,button,panel,label,tab}=sharedTerms;
   if(tab){tab.hidden=false;tab.disabled=false;delete tab.dataset.businessAllowed;}
   marker.replaceWith(panel);button.remove();panel.hidden=false;panel.classList.add('hidden');
   if(label)panel.setAttribute('aria-labelledby',label);else panel.removeAttribute('aria-labelledby');
   sharedTerms=null;
  }
  if(!status||!needed||sharedTerms)return;
  const panel=document.getElementById('memberTermsPanel');
  if(!panel)return;
  const tab=document.getElementById('memberTermsTab');
  if(tab){tab.hidden=true;tab.disabled=true;tab.dataset.businessAllowed='false';}
  if(tab?.getAttribute('aria-selected')==='true')window.MemberWorkspaceTabs?.select('tiers');
  const marker=document.createComment('member-terms original location');
  panel.before(marker);
  const button=document.createElement('button');
  button.type='button';button.id='sharedMemberTermsShortcut';button.className='button button-outline';button.textContent='設定會員加入條款';
  button.setAttribute('aria-controls',panel.id);button.setAttribute('aria-expanded','false');
  panel.classList.add('hidden');panel.hidden=true;
  sharedTerms={marker,button,panel,tab,label:panel.getAttribute('aria-labelledby'),business:data.business?.slug};
  panel.setAttribute('aria-labelledby',button.id);
  button.addEventListener('click',()=>{
   panel.hidden=!panel.hidden;panel.classList.toggle('hidden',panel.hidden);
   button.setAttribute('aria-expanded',String(!panel.hidden));
   if(!panel.hidden)window.dispatchEvent(new CustomEvent('member-workspace-selected',{detail:{workspace:'terms'}}));
  });
  status.append(button,panel);
 }
 const grantFeatures={points:['membership','points'],serviceTime:['membership'],byService:['membership','points','booking']};
 function canUseGrantOption(key,data=latest){
  const features=grantFeatures[key];
  if(!features)return false;
  if(!data)return true;
  if(!features.every(feature=>data.features?.[feature]===true))return false;
  if(data.authorization==='platform-root'||window.NativeAdminWorkbench)return canUseMemberAction('manualGrant',data);
  return data.operatorCapabilities?.memberGrantOptions?.[key]!==false;
 }
 const canUsePointsAction=(key,data=latest)=>data?.authorization==='platform-root'
  || data?.operatorCapabilities?.pointsActions?.[key]!==false;
 const canUseBookingSetting=(key,data=latest)=>data?.authorization==='platform-root'
  ||data?.operatorCapabilities?.bookingSettings?.[key]!==false;
 const canCancelBooking=(data=latest)=>data?.features?.booking===true&&
   (data.authorization==='platform-root'||data.operatorCapabilities?.bookingCancel===true);
 const canEditServiceCatalog=(data=latest)=>data?.authorization==='platform-root'||data?.operatorCapabilities?.serviceCatalog!==false;
 function apply(data,technicianObservedAt=Date.now()){
  const native=data.authorization==='platform-root';
   const signature=[...Object.keys(panels),'frontdesk'].map(key=>data.features?.[key]===true?'1':'0').join('')
    +(data.features?.technician===false?'0':'1')+(canConfigureNative('membership',data)?'m':'')+(canConfigureNative('points',data)?'p':'')+(canConfigureNative('booking',data)?'b':'')+(canConfigureNative('events',data)?'e':'')+(canUseNativeTicketVisibility(data)?'v':'')+(closedEventDefinitions(data)?'d':'')+(closedActivityDefinitions(data)?'a':'')
    +(data.operatorCapabilities?.memberRecords===false?'0':'1')
    +(canManageTechnicianRoster(data)?'1':'0')
    +['technicianProfile','technicianServices','technicianParameters'].map(key=>data.operatorCapabilities?.[key]===true?'1':'0').join('')
    +(data.operatorCapabilities?.directEventAward===true?'1':'0')
    +Object.keys(grantFeatures).map(key=>canUseGrantOption(key,data)?'1':'0').join('')
    +['manage','grant'].map(key=>canUsePointsAction(key,data)?'1':'0').join('')
    +['tiers','terms'].map(key=>canConfigureMembershipSetting(key,data)?'1':'0').join('')
    +['shared','messages','risk'].map(key=>canUseBookingSetting(key,data)?'1':'0').join('')
    +(canCancelBooking(data)?'1':'0')
    +(canEditServiceCatalog(data)?'1':'0')
    +['status','remove','forceLogout','grantPresets','manualGrant'].map(key=>canUseMemberAction(key,data)?'1':'0').join('');
  const changed=signature!==grantSignature;grantSignature=signature;
  const fresh=data!==latest;
  // A different merchant can have exactly the same permissions. Discard the
  // prior identity and roster before rendering even in that case.
  if(latest?.business?.slug&&latest.business.slug!==data.business?.slug){
   const modal=document.getElementById('bookingAdminCrudModal');
   if(modal?.querySelector('[data-phone-booking-form]'))
    modal.dispatchEvent(new CustomEvent('business-access-revoked',{bubbles:true}));
  }
  latest=data;
  if(fresh)window.AdminPlatinumExchange?.apply(data);
  if(fresh)window.MemberWorkspaceTabs?.applyRewards?.(data);
  syncReviewBadgeSession(data);
  if(fresh&&native){
   if(reviewBadgeSession)observeTechnicianReviewCount(data.pendingTechnicianReviewCount,technicianObservedAt);
   else pendingNativeBadge={data,technicianObservedAt};
  }
  renderReviewBadge();
  if(canUseNativeTicketVisibility(data)&&!document.getElementById('nativeTicketVisibilityScript')){
   const script=document.createElement('script');
   script.id='nativeTicketVisibilityScript';
   script.src='./ticket-visibility.js?v=root-ticket-visibility-20261208-1&plain-copy=20261225-3';
   script.dataset.nativeWorkbenchOnly='true';
   script.addEventListener('error',()=>script.remove(),{once:true});
   document.head.append(script);
  }
  for(const [feature,name]of Object.entries(panels)){
   const tab=document.getElementById(name+'Tab'),panel=document.getElementById(name+'Panel');
   const enabled=data.features[feature]===true;
   const activityDrafts=feature==='calendar'&&closedActivityDefinitions(data);
   const allowed=enabled||canConfigureNative(feature,data)||activityDrafts||(feature==='membership'&&canOpenMemberWorkspace(data));
   if(tab){
    tab.hidden=!allowed;tab.disabled=!allowed;tab.dataset.businessAllowed=String(allowed);
    if(feature==='membership')tab.textContent=allowed&&!enabled?'會員卡（未啟用）':'會員卡';
    if(feature==='calendar')tab.textContent=activityDrafts?'會員活動（未啟用）':'會員活動';
    if(feature==='points')tab.textContent=allowed&&!enabled?'集點卡（未啟用）':'集點卡';
    if(feature==='events')tab.textContent=allowed&&!enabled?'活動票券（未啟用）':'活動票券';
    if(feature==='booking'){
     tab.dataset.configOnly=String(allowed&&!enabled);
     tab.setAttribute('aria-label',allowed&&!enabled?'預約（未啟用）':'預約');
     let inactive=tab.querySelector('[data-root-booking-inactive]');
     if(allowed&&!enabled){
      if(!inactive){inactive=document.createElement('span');inactive.dataset.rootBookingInactive='true';tab.append(inactive);}
      inactive.textContent='（未啟用）';
     }else inactive?.remove();
    }
   }
   if(panel){
    if(feature==='calendar'){
     const draftPanel=document.getElementById('closedActivitySettings');
     const liveCalendar=panel.querySelector('.calendar-workspace');
     if(draftPanel)draftPanel.hidden=!activityDrafts;
     if(liveCalendar){liveCalendar.hidden=activityDrafts;liveCalendar.classList.toggle('hidden',activityDrafts);}
    }
    if(feature==='events'){
     panel.dataset.eventSettingsOnly=String(allowed&&!enabled);
     panel.dataset.eventDefinitionDrafts=String(closedEventDefinitions(data));
    }
    panel.hidden=!allowed;
    if(!allowed)panel.classList.add('hidden');
   }
  }
  syncTechnicianScope(data);
  const lineTab=document.getElementById('lineSettingsTab'),linePanel=document.getElementById('lineSettingsPanel');
  const hasGrants=memberLineScope===data.business?.slug&&memberLineAllowed;
  if(lineTab){
    lineTab.hidden=!hasGrants;lineTab.disabled=!hasGrants;lineTab.dataset.businessAllowed=String(hasGrants);
    const label=rootMerchantManagement(data)&&hasGrants&&!lineFeatures.some(f=>data.features?.[f]===true)
      ?'LINE 設定（未啟用）':'LINE 設定';
    if(lineTab.textContent!==label)lineTab.textContent=label;
   }
  if(!hasGrants && linePanel){linePanel.hidden=true;linePanel.classList.add('hidden');}
  const memberRecordsEnabled=data.features?.membership===true&&data.operatorCapabilities?.memberRecords!==false;
  const memberDirectoryEnabled=data.features?.membership===true;
  const usage=document.getElementById('memberUsageTab');
  if(usage){
   const selected=usage.getAttribute('aria-selected')==='true';
   usage.hidden=!memberRecordsEnabled;usage.disabled=usage.hidden;usage.dataset.businessAllowed=String(!usage.hidden);
   if(selected&&!memberRecordsEnabled&&!native&&memberDirectoryEnabled)window.MemberWorkspaceTabs?.select('directory');
  }
  const directory=document.getElementById('memberDirectoryTab');
  if(native&&directory){directory.hidden=!memberDirectoryEnabled;directory.disabled=directory.hidden;directory.dataset.businessAllowed=String(!directory.hidden);}
  if(native){
   const subtitle=document.querySelector('#memberDirectoryTab small');
   if(subtitle)subtitle.textContent=nativeTermsInMemberTab(data)?'查詢、會員 360 與強制下線':'查詢會員名冊與會員 360';
   if(!memberRecordsEnabled&&
      document.querySelector('#memberDirectoryTab[aria-selected="true"],#memberUsageTab[aria-selected="true"]'))
    window.MemberWorkspaceTabs?.select('tiers');
  }
  if(!document.getElementById('businessWorkspaceStatus')){
   const status=document.createElement('section');status.id='businessWorkspaceStatus';status.className='form-message success';status.setAttribute('role','status');
   const text=document.createElement('span');
   if(native){
    status.dataset.nativeWorkbenchContext='true';
    status.setAttribute('role','region');status.setAttribute('aria-label','目前商家工作台');
    text.className='native-workbench-context';
    const role=document.createElement('small');role.className='native-workbench-role';role.textContent='總管理員 · 管理商家';
    const name=document.createElement('strong');name.dataset.nativeWorkbenchMerchant='true';
    const mode=document.createElement('span');mode.className='native-workbench-mode';
    mode.textContent=preparingFeatures(data)
      ?'未開通功能可先設定，不會對客人開放。':'只管理目前商家。';
    text.append(role,name,mode);
   }else text.textContent=(data.business?.name||'商家')+'｜審核已通過，已核准功能可立即使用。 ';
   status.append(text);
   if(!native){
    const back=document.createElement('a');back.href='/admin/';back.dataset.businessSwitch='true';back.textContent='返回我的商家';back.className='button button-outline';
    status.append(back);
   }
   document.querySelector('#adminView')?.prepend(status);
  }
  const status=document.getElementById('businessWorkspaceStatus');
  if(fresh)renderMerchantUsage(data.business?.slug,data.merchantUsage,technicianObservedAt);
  const currentMerchant=status?.querySelector('[data-native-workbench-merchant]');
  if(currentMerchant) currentMerchant.textContent=data.business?.name||'商家';
  syncSharedTerms(status,data);
  if(!sharedTerms){
   const tab=document.getElementById('memberTermsTab');
   const panel=document.getElementById('memberTermsPanel');
   const permitted=canConfigureMembershipSetting('terms',data);
   if(tab){
    tab.hidden=!permitted;tab.disabled=!permitted;tab.dataset.businessAllowed=String(permitted);
    if(!permitted&&tab.getAttribute('aria-selected')==='true')window.MemberWorkspaceTabs?.select('directory');
   }
   if(panel){
    panel.hidden=!permitted;
    if(!permitted)panel.classList.add('hidden');
   }
  }
  const preset=document.getElementById('manageGrantMessagesButton');
  if(preset)preset.hidden=!canUseMemberAction('grantPresets',data);
  if(nativeGrantPresets(data)){
   const presetHost=data.features?.membership===true&&nativeTermsInMemberTab(data)
    ?document.querySelector('#memberDirectoryPanel .member-directory-toolbar-row')
    :data.features?.membership===true||nativeTermsInMemberTab(data)
      ?document.querySelector('#membersPanel .member-workspace-heading .heading-actions'):status;
   if(preset&&presetHost&&preset.parentElement!==presetHost)presetHost.append(preset);
  }
  if(status){
   let frontdesk=status.querySelector('[data-frontdesk-settings-entry]');
   const frontdeskEnabled=data.features?.booking===true&&data.features?.frontdesk===true;
   const frontdeskSettingsAllowed=native?rootMerchantManagement(data)&&Boolean(window.NativeMerchantWorkbench):frontdeskEnabled;
   if(frontdeskSettingsAllowed&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(data.business?.slug||'')){
    if(!frontdesk){
     frontdesk=document.createElement('a');frontdesk.dataset.frontdeskSettingsEntry='true';
     frontdesk.className='button button-outline';frontdesk.textContent='櫃檯設定';status.append(frontdesk);
    }
    frontdesk.textContent=native&&!frontdeskEnabled?'櫃檯設定（未啟用）':'櫃檯設定';
    frontdesk.href=native?window.NativeMerchantWorkbench.entry(data.business.slug,'frontdesk'):
      '/admin/frontdesk-settings/?business='+encodeURIComponent(data.business.slug);
   }else frontdesk?.remove();
  }
  window.BusinessLineSettings?.apply(data);
  applyIntegrations();
  const selected=document.querySelector('#adminView .surface-nav [aria-selected="true"]');
  if(selected?.dataset.businessAllowed==='false'){
   const fallback=document.querySelector('#adminView .surface-nav button[data-business-allowed="true"]');
   if(fallback){selectTab(fallback);fallback.click();}
   else selected.setAttribute('aria-selected','false');
  }else if(selected?.id==='technicianTab'){
   selectTab(selected);
  }else if(selected===lineTab){
   selectLineTab();
  }
  if(changed)window.dispatchEvent(new CustomEvent('member-admin:features-updated'));
 }
 function select(){
  const requested=new URLSearchParams(location.search).get('feature');
  if(!latest){
   syncTechnicianScope();
   if(requested==='technician'&&technicianAllowed)document.getElementById('technicianTab')?.click();
   return;
  }
  apply(latest);
  const chosen=requested==='technician'&&technicianAllowed?document.getElementById('technicianTab')
   :requested&&panels[requested]&&(latest.features?.[requested]||canConfigureNative(requested,latest)||(requested==='calendar'&&closedActivityDefinitions(latest))||(requested==='membership'&&canOpenMemberWorkspace(latest)))?document.getElementById(panels[requested]+'Tab'):null;
  const current=document.querySelector('.surface-nav [aria-selected="true"]:not([hidden]):not(:disabled)');
  (chosen||current||document.querySelector('.surface-nav button[data-business-allowed="true"]'))?.click();
 }
 document.getElementById('lineSettingsTab')?.addEventListener('click',selectLineTab);
 document.getElementById('technicianTab')?.addEventListener('click',selectTechnicianTab);
 window.addEventListener('booking-admin:technicians-refresh-requested',openTechnicianReview);
 window.addEventListener('member-admin-session-ready',()=>{
  syncReviewBadgeSession(latest);renderReviewBadge();
  if(!latest)syncTechnicianScope();openTechnicianReview();
 });
 window.addEventListener('member-admin-data-refreshed',()=>{
  const pending=pendingNativeBadge;pendingNativeBadge=null;
  if(pending?.data===latest)observeTechnicianReviewCount(latest.pendingTechnicianReviewCount,pending.technicianObservedAt);
 });
 window.addEventListener('member-system:merchant-usage',({detail})=>{
  if(latest?.authorization!=='platform-root'&&detail)renderMerchantUsage(detail.business,detail.usage,detail.observedAt);
 });
 window.addEventListener('member-system:technician-review-count',({detail})=>{
  if(latest?.authorization!=='platform-root'&&detail?.business===technicianScope)
   observeTechnicianReviewCount(detail.count,detail.observedAt);
 });
 document.addEventListener('technician-review-count-updated',({target,detail})=>{
  if(target===document.getElementById('technicianReviewRoot')&&detail?.business===technicianScope)
   observeTechnicianReviewCount(detail.count,detail.observedAt);
 });
 for(const event of ['pagehide','native-admin:access-ended','member-admin-session-cleared']){
  window.addEventListener(event,()=>{pendingNativeBadge=null;reviewBadgeCount=null;reviewBadgeObservedAt=Date.now();renderReviewBadge();clearMerchantUsage();});
 }
 document.querySelector('#adminView .surface-nav')?.addEventListener('click',event=>{
  if(event.target.closest('#lineSettingsTab,#technicianTab'))return;
  for(const id of ['lineSettings','technician']){
   const tab=document.getElementById(id+'Tab'),panel=document.getElementById(id+'Panel');
   if(tab)tab.setAttribute('aria-selected','false');
   if(panel){panel.hidden=true;panel.classList.add('hidden');}
  }
  const selected=event.target.closest('button[role="tab"]');
  const selectedPanel=selected?.getAttribute('aria-controls');
  if(selectedPanel && selected?.dataset.businessAllowed!=='false'){
   const node=document.getElementById(selectedPanel);if(node)node.hidden=false;
  }
 });
 document.addEventListener('click',event=>{const target=event.target.closest?.('[data-business-allowed="false"]');if(target){event.preventDefault();event.stopImmediatePropagation();}},true);
 window.addEventListener('member-admin-ready',select);
 // Booking and other extensions may mount after the initial bootstrap.
 // Apply current grants before a late tab or panel becomes available.
 const observer=new MutationObserver(()=>{if(latest)apply(latest);});
 for(const target of [document.getElementById('adminView'),document.querySelector('#adminView .surface-nav')])
  if(target)observer.observe(target,{childList:true});
 // This observer only annotates integrations. Re-running the full workspace
 // mount for every descendant mutation would recursively rebuild LINE panels.
 applyIntegrations();
 const integrationObserver=new MutationObserver(applyIntegrations);
 integrationObserver.observe(document.body,{childList:true,subtree:true});
 let memberLineScope='',memberLineAllowed=false;
 window.addEventListener('member:access-ended',({detail})=>{
  if(detail?.code!=='ADMIN_ACCESS_REVOKED'||window.NativeAdminWorkbench)return;
  // The page is terminal. Do not let late panels remount the old merchant
  // after the dashboard clears, or fall back to permissive legacy defaults.
  observer.disconnect();integrationObserver.disconnect();
  latest={features:{membership:false},operatorCapabilities:{
   memberRecords:false,technicianReview:false,serviceCatalog:false,
   membershipSettings:{tiers:false,terms:false},pointsActions:{manage:false,grant:false},
   bookingSettings:{shared:false,messages:false,risk:false},
  }};
  reviewBadgeSession=null;sharedTerms=null;
  memberLineScope='';memberLineAllowed=false;technicianAllowed=false;
  revokeTechnicianScope();
  window.BusinessLineSettings?.clear();
 });
 function setLineSettingsAccess(scope,allowed) {
  if(!scope || scope!==latest?.business?.slug)return;
  if(memberLineScope===scope&&memberLineAllowed===allowed)return;
  memberLineScope=scope;memberLineAllowed=allowed;
  apply(latest);
 }
 function syncBookingDialogAccess() {
  const dialog=document.getElementById('bookingAdminCrudModal');
  if(latest&&dialog)gate(dialog,'booking');
  const tech=document.getElementById('bookingAdminTechnicianModal');
  if(latest&&tech)gate(tech,'booking');
 }
 function observeNativeMerchantUsage(business,usage,observedAt){
  if(latest?.authorization==='platform-root'&&window.NativeAdminWorkbench)
   renderMerchantUsage(business,usage,observedAt);
 }
 window.BusinessWorkspace=Object.freeze({apply,canCancelBooking,observeNativeMerchantUsage,setLineSettingsAccess,canEditServiceCatalog,canUseBookingSetting,canUseGrantOption,canUsePointsAction,canConfigureMembershipSetting,canReadMemberRecords:()=>latest?.operatorCapabilities?.memberRecords!==false,canUseMemberAction,canDirectlyAwardMemberEventTicket:()=>latest?.operatorCapabilities?.directEventAward===true,canUseRosterMemberAction:action=>canUseMemberAction(action)&&latest?.operatorCapabilities?.memberActions?.[action]===true,canReviewTechnicians:()=>latest?.operatorCapabilities?.technicianReview!==false,hasTechnicianMerchantScope:()=>Boolean(latest?.business?.slug),allowsTechnicianOperations:()=>permitsTechnicianOperations(),canManageTechnicianRoster,canEditTechnicianParameters,canEditTechnicianDetails:kind=>["profile","services"].includes(kind)&&latest?.operatorCapabilities?.[kind==="profile"?"technicianProfile":"technicianServices"]===true,offerRuleScope:feature=>latest?.operatorCapabilities?.offerRules?.[feature]||null,syncBookingDialogAccess,canConfigureGrantPresets:()=>canManagePresets(latest),canUseNativeTicketVisibility:()=>canUseNativeTicketVisibility(latest),closedEventDefinitions:()=>closedEventDefinitions(latest),deferredOfferCalendar:()=>deferredOfferCalendar(latest),closedActivityDefinitions:()=>closedActivityDefinitions(latest),allowsNormalRootTechnicianDraft:()=>normalRootTechnicianDraft(latest),allowsTechnicianSchedulePreparation:()=>nativeGrantPresets(latest)&&latest.configurableFeatures?.booking===true&&
  ((window.NativeAdminWorkbench?.isPreparingFeatures?.()===true&&latest.features?.booking!==true)||window.NativeAdminWorkbench?.isPreparingTechnicianSchedule?.()===true),canConfigure:feature=>!latest||latest.features?.[feature]===true||canConfigureNative(feature,latest),allowsTechnicianCalendar:business=>Boolean(business&&technicianScope===business),allows:(...features)=>!latest||features.every(feature=>latest.features?.[feature]===true)});
})();
