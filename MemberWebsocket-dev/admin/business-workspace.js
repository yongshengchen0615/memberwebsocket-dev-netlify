(() => {
 'use strict';
 const panels={membership:'members',points:'cards',events:'events',calendar:'calendar',booking:'booking'};
 const lineFeatures=['membership','points','events','calendar','booking'];
 let latest=null,grantSignature='',technicianScope='',technicianAllowed=false,sharedTerms=null;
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
  ['#fixedTicketCalendarEnabled','events calendar','.fixed-ticket-inline-actions'],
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
  ['#memberModal,#memberRecordsModal,#grantModal,#messagePresetModal','membership'],
  ['#cardEditorModal,#ticketEditorModal','points'],
  ['#eventTicketEditorModal','events'],
  ['#calendarEditorModal','calendar'],
  ['#eventTicketCalendarInfoModal','events calendar'],
  ['#bookingAdminCrudModal,#bookingAdminTechnicianModal,#accessibleAdminModal,#accessibleAdminRecordModal','booking'],
  ['#bookingAdminPrimaryRewardHint','booking membership points'],
  ['#accessibleAdminBenefitFields,#accessibleAdminRecordBenefits','booking points|events','fieldset,section'],
  ['#accessibleAdminPointSummary','booking points'],
 ];
 function gate(node,required){
  const allowed=required.split(' ').every(group=>group.split('|').some(feature=>latest.features?.[feature]===true));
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
  // Retired event-bonus controls must not survive older or dynamically mounted markup.
  document.getElementById('calendarBonusPointsControls')?.remove();
  if(!latest||typeof document==='undefined'||!document)return;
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
  const scope=hasBooking&&data?.features?.technician!==false&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(candidate)?candidate:'';
  const legacy=hasBooking&&!candidate&&!session?.config?.business&&!window.BusinessContext?.slug;
  if(technicianScope!==scope)revokeTechnicianScope();
  technicianScope=scope;technicianAllowed=Boolean(scope||legacy||(hasBooking&&data?.features?.technician===false&&candidate));
  const catalogOnly=data?.features?.technician===false;
  if(tab)tab.textContent=catalogOnly?'預約項目':'技師';
  const heading=document.getElementById('technicianHeading');
  if(heading)heading.textContent=catalogOnly?'預約項目':'技師';
  const intro=document.getElementById('technicianIntro');
  if(intro)intro.textContent=catalogOnly?'管理預約項目與類型。技師功能由總管理員開通。':'查看技師申請與審核，管理技師名冊和可服務的預約項目。';
  const review=document.getElementById('technicianReviewRoot');
  if(review)review.hidden=catalogOnly;
  if(catalogOnly){
   const editor=document.getElementById('bookingAdminTechnicianModal');
   if(editor&&!editor.classList.contains('hidden'))editor.querySelector('.booking-admin-modal-close')?.click();
  }
  const roster=document.getElementById('technicianRosterRoot');
  if(roster)roster.dataset.catalogOnly=String(catalogOnly);
  const rosterTab=document.getElementById('bookingAdminTechniciansSubtab');
  if(rosterTab){
   rosterTab.hidden=catalogOnly;rosterTab.disabled=catalogOnly;
   if(catalogOnly&&rosterTab.getAttribute('aria-selected')==='true')document.getElementById('bookingAdminServicesSubtab')?.click();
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
  window.dispatchEvent(new Event('member-admin:technician-calendar-opened'));
 }


 function syncSharedTerms(status,data){
  const needed=data.features?.membership!==true
    && ['points','events','calendar','booking'].some(key=>data.features?.[key]===true);
  if(sharedTerms && (!needed || sharedTerms.business!==data.business?.slug)){
   const {marker,button,panel,label}=sharedTerms;
   marker.replaceWith(panel);button.remove();panel.hidden=false;panel.classList.add('hidden');
   if(label)panel.setAttribute('aria-labelledby',label);else panel.removeAttribute('aria-labelledby');
   sharedTerms=null;
  }
  if(!status||!needed||sharedTerms)return;
  const panel=document.getElementById('memberTermsPanel');
  if(!panel)return;
  const marker=document.createComment('member-terms original location');
  panel.before(marker);
  const button=document.createElement('button');
  button.type='button';button.id='sharedMemberTermsShortcut';button.className='button button-outline';button.textContent='設定會員加入條款';
  button.setAttribute('aria-controls',panel.id);button.setAttribute('aria-expanded','false');
  panel.classList.add('hidden');panel.hidden=true;
  sharedTerms={marker,button,panel,label:panel.getAttribute('aria-labelledby'),business:data.business?.slug};
  panel.setAttribute('aria-labelledby',button.id);
  button.addEventListener('click',()=>{
   panel.hidden=!panel.hidden;panel.classList.toggle('hidden',panel.hidden);
   button.setAttribute('aria-expanded',String(!panel.hidden));
   if(!panel.hidden)window.dispatchEvent(new CustomEvent('member-workspace-selected',{detail:{workspace:'terms'}}));
  });
  status.append(button,panel);
 }
 function apply(data){
  const native=data.authorization==='platform-root';
  const signature=[...Object.keys(panels),'frontdesk'].map(key=>data.features?.[key]===true?'1':'0').join('')
    +(data.features?.technician===false?'0':'1');
  const changed=signature!==grantSignature;grantSignature=signature;
  latest=data;
  for(const [feature,name]of Object.entries(panels)){
   const tab=document.getElementById(name+'Tab'),panel=document.getElementById(name+'Panel');
   const allowed=data.features[feature]===true;
   if(tab){tab.hidden=!allowed;tab.disabled=!allowed;tab.dataset.businessAllowed=String(allowed);}
   if(panel){panel.hidden=!allowed;if(!allowed)panel.classList.add('hidden');}
  }
  syncTechnicianScope(data);
  const lineTab=document.getElementById('lineSettingsTab'),linePanel=document.getElementById('lineSettingsPanel');
  const hasGrants=memberLineScope===data.business?.slug&&memberLineAllowed;
  if(lineTab){lineTab.hidden=!hasGrants;lineTab.disabled=!hasGrants;lineTab.dataset.businessAllowed=String(hasGrants);}
  if(!hasGrants && linePanel){linePanel.hidden=true;linePanel.classList.add('hidden');}
  const usage=document.getElementById('memberUsageTab');
  if(usage){usage.hidden=native||!data.features.membership;usage.disabled=usage.hidden;usage.dataset.businessAllowed=String(!usage.hidden);}
  if(native){
   const directory=document.getElementById('memberDirectoryTab');
   if(directory){directory.hidden=true;directory.disabled=true;directory.dataset.businessAllowed='false';}
   if(document.querySelector('#memberDirectoryTab[aria-selected="true"],#memberUsageTab[aria-selected="true"]'))
    window.MemberWorkspaceTabs?.select('tiers');
  }
  if(!document.getElementById('businessWorkspaceStatus')){
   const status=document.createElement('section');status.id='businessWorkspaceStatus';status.className='form-message success';status.setAttribute('role','status');
   const text=document.createElement('span');text.textContent=(data.business?.name||'商家')+
    (native?'｜以總管理員身分編輯商家設定。 ':'｜審核已通過，已核准功能可立即使用。 ');
   const back=document.createElement('a');back.href=native?'/platform/':'/admin/';back.dataset.businessSwitch='true';back.textContent=native?'返回總管理端':'返回我的商家';back.className='button button-outline';
   status.append(text,back);document.querySelector('#adminView')?.prepend(status);
  }
  const status=document.getElementById('businessWorkspaceStatus');
  syncSharedTerms(status,data);
  if(status){
   let frontdesk=status.querySelector('[data-frontdesk-settings-entry]');
   if((!native||window.NativeMerchantWorkbench) && data.features?.booking===true && data.features?.frontdesk===true && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(data.business?.slug||'')){
    if(!frontdesk){
     frontdesk=document.createElement('a');frontdesk.dataset.frontdeskSettingsEntry='true';
     frontdesk.className='button button-outline';frontdesk.textContent='櫃檯設定';status.append(frontdesk);
    }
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
   :requested&&panels[requested]&&latest.features?.[requested]?document.getElementById(panels[requested]+'Tab'):null;
  const current=document.querySelector('.surface-nav [aria-selected="true"]:not([hidden]):not(:disabled)');
  (chosen||current||document.querySelector('.surface-nav button[data-business-allowed="true"]'))?.click();
 }
 document.getElementById('lineSettingsTab')?.addEventListener('click',selectLineTab);
 document.getElementById('technicianTab')?.addEventListener('click',selectTechnicianTab);
 window.addEventListener('booking-admin:technicians-refresh-requested',openTechnicianReview);
 window.addEventListener('member-admin-session-ready',()=>{if(!latest)syncTechnicianScope();openTechnicianReview();});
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
 function setLineSettingsAccess(scope,allowed) {
  if(!scope || scope!==latest?.business?.slug)return;
  if(memberLineScope===scope&&memberLineAllowed===allowed)return;
  memberLineScope=scope;memberLineAllowed=allowed;
  apply(latest);
 }
 window.BusinessWorkspace=Object.freeze({apply,setLineSettingsAccess,allowsTechnicianCalendar:business=>Boolean(business&&technicianScope===business),allows:(...features)=>!latest||features.every(feature=>latest.features?.[feature]===true)});
})();
