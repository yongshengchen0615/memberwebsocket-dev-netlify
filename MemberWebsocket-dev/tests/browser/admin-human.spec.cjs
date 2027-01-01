const {test,expect}=require('playwright/test');
const {startFixture,fixture,transport,today,version}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>host.close());
test.beforeEach(async({page},info)=>{
  const run=String(info.testId);const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',dialog=>dialog.accept());
  const handleFixtureRoute=async route=>{
    if(route.request().url().includes('/storage/'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text y="40">QA receipt</text></svg>'});
    const {action,operation,...payload}=route.request().postDataJSON();
    if(info.disabledMemberSettlement && action==='admin.booking.status.complete'){
      (info.disabledMemberAttempts??=[]).push(payload.confirmDisabledMember);
      if(payload.confirmDisabledMember!==true)return route.fulfill({status:409,json:{ok:false,error:{
        code:'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED',message:'此用戶已停用，確定要結算嗎？',
      }}});
    }
    try {
      const data=await transport(host.sessions.get(run),action||operation,payload,new URL(route.request().url()).pathname.split('/').at(-1));
      if((action||operation)==='admin.calendar-items.save'&&info.calendarResponseGate)await info.calendarResponseGate;
      if((action||operation)==='admin.booking.resources.bootstrap'&&info.phoneResourceGate)await info.phoneResourceGate;
      await route.fulfill({json:{ok:true,data}});
    }
    catch(e){await route.fulfill({status:e.status||400,json:{ok:false,error:{code:e.code,message:e.message}}});}
  };
  await page.route('https://fixture.supabase.co/**',handleFixtureRoute);
  // The canonical admin transport is served from the local fixture URL.
  // Route it through the same response gate so the real pending-write UI
  // state is tested, including save-button blocking before acknowledgement.
  await page.route(host.base+'/functions/v1/api',handleFixtureRoute);
  await page.route(host.base+'/functions/v1/booking-admin-operations',handleFixtureRoute);
  // Keep the status code and ordering of the queue requests in both
  // runners. The small HTTP fixture otherwise flattens failures into 400.
  if(/^AC509-00[69]/.test(info.title)){
    for(const endpoint of ['booking-api','booking-admin-api','booking-group-api','booking-contact-api','booking-group-details-api'])
      await page.route(host.base+'/functions/v1/'+endpoint,handleFixtureRoute);
  }
  if (info.title.startsWith('AC429-')) await page.route(host.base+'/functions/v1/booking-api',handleFixtureRoute);
  if (info.title.startsWith('AC-ADMIN-REGISTER-007')) await page.route(host.base+'/functions/v1/booking-group-api',handleFixtureRoute);
  // Keep the obsolete extension stub isolated for retired-path regressions.
  await page.route(host.base+'/functions/v1/grant-automation',handleFixtureRoute);
  await page.route('https://nominatim.openstreetmap.org/**',r=>r.fulfill({json:[{lat:'25.033',lon:'121.5654',display_name:'QA Taipei'}]}));
  // No real member, LINE message, map service or database is reachable.
  await page.route(/https?:\/\/(?!127\.0\.0\.1|fixture\.supabase\.co|nominatim\.openstreetmap\.org)/,r=>r.abort());
  const scenario=fixture();
  // Booking resources can load before adminView is visible. Seed existing
  // service assignments before either the page or its bootstrap requests run.
  if(info.title.startsWith('BOOKING_SERVICE —')) {
    scenario.technicians.find(t=>t.technicianId==='tech-1').allowedServiceIds=['service-1'];
  }
  if(info.title.startsWith('AC509-')){
    scenario.features={booking:true,membership:true,points:true,events:true,calendar:true};
    scenario.operatorCapabilities={bookingCancel:true};
  }
  // The initial booking resources request may finish before the tab opens.
  if(info.title.startsWith('AC505-064 '))scenario.settings.primaryTechnicianIds=['tech-1'];
  if(info.title.startsWith('AC429-')){
    scenario.features={booking:true,membership:true,points:true,events:true,calendar:true};
    scenario.operatorCapabilities={bookingCancel:true,memberRecords:!info.title.startsWith('AC429-03')};
    Object.assign(scenario.settings,{primaryTechnicianIds:['tech-1'],maxPartySize:2,allowMemberOnsiteGeneral:true,maxAdvanceDays:1});
    scenario.members=scenario.members.map((m,i)=>({...m,memberId:'70000000-0000-4000-8000-00000000000'+(i+1),
      lineUserId:'U'+String(i+1).repeat(32),displayName:'陳小姐',memberCode:'AB0000'+(i+1),isTestAccount:false,salutation:'ms'}));
    scenario.proxyMembers=scenario.members.slice();
  }
  host.sessions.set(run,scenario);
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  info.fixture=host.sessions.get(run);info.browserErrors=errors;
});
test.afterEach(async({page},info)=>{
  expect(info.fixture?.unexpected||[], 'All API actions must be modeled explicitly').toEqual([]);
  expect(info.browserErrors||[], 'No uncaught production UI errors').toEqual([]);
  if(typeof page.screenshot==='function' && /BOOKING_ACCESSIBLE|BOOKING_RELEASED_TICKET/.test(info.title)) await info.attach('admin-final-state',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  await info.attach('admin-interaction-evidence',{body:JSON.stringify({evidence:'chromium-isolated-transport',calls:info.fixture?.calls},null,2),contentType:'application/json'});
});
const click=(p,id)=>p.locator('#'+id).click();
const fill=(p,id,value)=>p.locator('#'+id).fill(String(value));
const select=(p,id,value)=>p.locator('#'+id).selectOption(String(value));
const calls=(s,a)=>s.calls.filter(c=>c.action===a);
async function openMember360(p){await p.locator('[data-action="view-records"]').first().click();await expect(p.locator('#memberRecordsModal')).toBeVisible();}
async function openMember(p){await openMember360(p);await p.getByRole('button',{name:'狀態'}).click();await expect(p.locator('#memberModal')).toBeVisible();}
async function openCard(p){await click(p,'cardsTab');await click(p,'newCardButton');await fill(p,'cardTitle','QA new card');await select(p,'cardStatus','draft');await p.locator('#rewardRows [data-field="ticketTemplateId"]').selectOption('ticket-1');}
async function openEvent(p,type='coupon'){await click(p,'eventsTab');await click(p,'newEventTicketButton');await select(p,'eventTicketType',type);for(const [id,value] of Object.entries({eventTicketTitle:'QA event',eventTicketDescription:'QA description',eventTicketUsageMethod:'QA usage',eventTicketUsageInstructions:'QA instructions'}))await fill(p,id,value);await select(p,'eventTicketStatus','draft');}
async function createOnCalendarDay(p,grid,kind){const workspace=p.locator({adminCalendarGrid:'#calendarPanel .admin-calendar',eventTicketCalendarGrid:'#eventTicketCalendarWorkspace',bookingOverviewCalendarGrid:'#bookingOverviewCalendarWorkspace'}[grid]);await expect(workspace.locator('[data-calendar-day-view]')).toBeVisible();await workspace.locator('[data-calendar-add]').click();await workspace.locator('[data-calendar-create="'+kind+'"]').click();}
async function openCalendar(p,type='event'){await click(p,'calendarTab');await click(p,'newCalendarItemButton');await expect(p.locator('#calendarItemType')).toHaveValue(type);await fill(p,'calendarItemTitle','QA calendar');await select(p,'calendarItemStatus','draft');await fill(p,'calendarItemStartsOn',today());}
async function booking(p,tab='bookingAdminServicesSubtab'){
  const technician=['bookingAdminServicesSubtab','bookingAdminTechniciansSubtab'].includes(tab);
  await click(p,technician?'technicianTab':'bookingTab');await click(p,tab);
  await expect(p.locator(technician?'#technicianCatalogStatus':'#bookingAdminSyncStatus')).toContainText('已同步');
}

test('MEMBER_DIRECTORY — only real-member roster, search, empty results and both pagination directions',async({page:p},info)=>{
  await expect(p.locator('#testMembersSubtab')).toHaveCount(0);
  await expect(p.locator('#realMembersSubtab')).toHaveCount(0);
  await expect(p.locator('#memberTableBody tr')).toHaveCount(2);
  await click(p,'memberNextPageButton');await expect(p.locator('#memberTableBody')).toContainText('TEST3');
  await click(p,'memberPrevPageButton');await expect(p.locator('#memberTableBody')).toContainText('TEST1');
  await fill(p,'memberSearch','TEST2');await expect(p.locator('#memberTableBody tr')).toHaveCount(1);await expect(p.locator('#memberTableBody')).toContainText('TEST2');
  await fill(p,'memberSearch','no-match');await expect(p.locator('#memberEmptyState')).toBeVisible();
  await fill(p,'memberSearch','');
  await expect(p.locator('#memberTableBody tr')).toHaveCount(2);
  expect(calls(info.fixture,'admin.members.list').every(c=>c.payload.memberKind==='real')).toBe(true);
});
test('MEMBER_PROFILE_STATUS — status editable but test-profile fields forbidden, disable and restore',async({page:p},info)=>{
  await openMember(p);
  await expect(p.locator('#memberDisplayName')).toHaveCount(0);
  await expect(p.locator('#memberTestProfileFields')).toHaveCount(0);
  await expect(p.locator('#memberIsTestAccount')).toHaveCount(0);
  await select(p,'memberStatus','disabled');await click(p,'saveMemberButton');
  await expect(p.locator('#memberModal')).toBeHidden();await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await p.getByRole('button',{name:'狀態'}).click();await expect(p.locator('#memberStatus')).toHaveValue('disabled');
  await select(p,'memberStatus','active');await click(p,'saveMemberButton');
  await expect(p.locator('#memberModal')).toBeHidden();
  const writes=calls(info.fixture,'admin.member.update');
  expect(writes).toHaveLength(2);
  expect(writes.every(c=>!Object.hasOwn(c.payload,'profile'))).toBe(true);
  expect(info.fixture.members[0].status).toBe('active');
});
test('MEMBER_TECHNICIAN_POLICY — member360 persists selected staff and restores unrestricted policy without a primary',async({page:p},info)=>{
  info.fixture.settings.primaryTechnicianId='';
  await p.setViewportSize?.({width:320,height:740});await openMember360(p);
  const button=p.getByRole('button',{name:'可預約技師',exact:true});
  await button.click();
  const panel=p.getByRole('region',{name:'指定會員可預約技師'});
  const enabled=panel.locator('form > label').filter({hasText:'只允許預約以下技師'}).locator('input');
  const first=typeof panel.getByLabel==='function'?panel.getByLabel('QA primary',{exact:true}):panel.locator('fieldset input[value="tech-1"]');
  const second=typeof panel.getByLabel==='function'?panel.getByLabel('QA secondary',{exact:true}):panel.locator('fieldset input[value="tech-2"]');
  await expect(enabled).toBeEnabled();
  if(typeof p.setViewportSize==='function')await expect.poll(()=>enabled.evaluate(el=>{const r=el.getBoundingClientRect();return r.width<=24&&r.height<=24;})).toBe(true);
  await enabled.check();
  await first.check();
  await expect(second).not.toBeChecked();
  await p.evaluate(()=>window.dispatchEvent(new Event('member-admin:features-updated')));
  await expect(first).toBeChecked();
  expect(calls(info.fixture,'admin.booking.member-technicians.get').length).toBe(1);
  if(typeof p.setViewportSize==='function')await expect.poll(()=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await panel.getByRole('button',{name:'儲存',exact:true}).click();
  await expect.poll(()=>calls(info.fixture,'admin.booking.member-technicians.save').length).toBe(1);
  await expect(panel.getByRole('status')).toContainText('已儲存');
  expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-1']);
  await button.click();await button.click();
  await expect(first).toBeChecked();
  await enabled.uncheck();
  await panel.getByRole('button',{name:'儲存',exact:true}).click();
  await expect.poll(()=>calls(info.fixture,'admin.booking.member-technicians.save').length).toBe(2);
  expect(info.fixture.members[0].allowedTechnicianIds).toBe(null);
});
test('MEMBER_PRIMARY_OPTION — individual opt-out is editable, saved and reopens without changing merchant designation',async({page:p},info)=>{
  info.fixture.settings.primaryTechnicianId='tech-1';
  info.fixture.members[0].allowedTechnicianIds=['tech-1','tech-2'];
  await p.setViewportSize?.({width:320,height:740});await openMember360(p);
  const button=p.getByRole('button',{name:'可預約技師',exact:true});await button.click();
  const panel=p.getByRole('region',{name:'指定會員可預約技師'});
  const required=panel.locator('form > label').filter({hasText:'必須預約活動專屬技師'}).locator('input');
  const first=panel.locator('fieldset input[value="tech-1"]');const second=panel.locator('fieldset input[value="tech-2"]');
  await expect(required).toBeChecked();await expect(first).toBeDisabled();
  await required.uncheck();await expect(first).toBeEnabled();await first.uncheck();await expect(second).toBeChecked();
  await panel.getByRole('button',{name:'儲存',exact:true}).click();await expect(panel.getByRole('status')).toContainText('已儲存');
  expect(info.fixture.members[0].requirePrimaryTechnicianOverride).toBe(false);
  expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-2']);
  expect(info.fixture.settings.primaryTechnicianId).toBe('tech-1');
  await button.click();await button.click();await expect(required).not.toBeChecked();
  await expect(first).not.toBeChecked();await expect(first).toBeEnabled();
  await required.check();await expect(first).toBeChecked();await expect(first).toBeDisabled();
  await panel.getByRole('button',{name:'儲存',exact:true}).click();await expect(panel.getByRole('status')).toContainText('已儲存');
  expect(info.fixture.members[0].requirePrimaryTechnicianOverride).toBe(true);
  expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-1','tech-2']);
  if(typeof p.setViewportSize==='function')expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('MEMBER_TECHNICIAN_POLICY_LAYOUT — member360 technician selector keeps compact controls across screen sizes',async({page:p},info)=>{
 info.fixture.settings.primaryTechnicianId='';
 await p.setViewportSize?.({width:320,height:740});await openMember360(p);
 await p.getByRole('button',{name:'可預約技師',exact:true}).click();
 const panel=p.getByRole('region',{name:'指定會員可預約技師'});
 const enabled=panel.locator('form > label').filter({hasText:'只允許預約以下技師'}).locator('input');
 const first=panel.locator('fieldset input[value="tech-1"]');
 const second=panel.locator('fieldset input[value="tech-2"]');
 await expect(enabled).toBeEnabled();
 await expect(first).toBeDisabled();
 // Both DOM and Chromium verify the actual label association and whole-row action.
 await expect(panel.locator('form > label span')).toHaveText('只允許預約以下技師');
 await panel.locator('form > label span').click();
 await expect(enabled).toBeChecked();
 await expect(first).toBeEnabled();
 await expect.poll(()=>first.evaluate(el=>el.closest('label').querySelector('span').textContent)).toBe('QA primary');
 await panel.locator('fieldset label').filter({hasText:'QA primary'}).locator('span').click();
 await expect(first).toBeChecked();
 await expect(second).not.toBeChecked();
 // Only Chromium has actual geometry; retain every viewport assertion there.
 if(typeof p.setViewportSize==='function')for(const width of [320,390,768,1280]){
  await p.setViewportSize({width,height:840});
  await expect.poll(()=>enabled.evaluate(el=>{const r=el.getBoundingClientRect(),label=el.closest('label'),t=label.querySelector('span');return r.width<=24&&r.height<=24&&label.getBoundingClientRect().height>=44&&t.clientWidth>100&&document.documentElement.scrollWidth<=innerWidth;})).toBe(true);
 }
});
test('MEMBER_TECHNICIAN_PRIMARY_LOCK — member360 always includes configured primary when saving a restricted roster',async({page:p},info)=>{
 info.fixture.technicians.reverse();
 await openMember360(p);
 const button=p.getByRole('button',{name:'可預約技師',exact:true});
 await button.click();
 const panel=p.getByRole('region',{name:'指定會員可預約技師'});
 const enabled=panel.locator('form > label').filter({hasText:'只允許預約以下技師'}).locator('input');
 const primary=panel.locator('fieldset input[value="tech-1"]');
 const secondary=panel.locator('fieldset input[value="tech-2"]');
 await expect(panel.locator('fieldset input').first()).toHaveValue('tech-1');
 await expect(primary).toBeChecked();
 await expect(primary).toBeDisabled();
 await enabled.check();
 await expect(primary).toBeChecked();
 await expect(primary).toBeDisabled();
 await expect(secondary).toBeEnabled();
 await secondary.check();
 await panel.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(panel.getByRole('status')).toContainText('已儲存');
 expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-1','tech-2']);
 await button.click();await button.click();
 await expect(primary).toBeChecked();
 await expect(primary).toBeDisabled();
 await expect(secondary).toBeChecked();
});
test('MEMBER_360 — status and grant actions, then history workspace member selector and categories',async({page:p},info)=>{
  await openMember360(p);
  const contact = p.locator('#memberRecordsOverview .member-records-overview-contact');
  await expect(contact.locator('span').nth(0)).toContainText('聯絡電話');
  await expect(contact.locator('span').nth(0)).toContainText('0912345678');
  await expect(contact.locator('span').nth(1)).toContainText('生日');
  await expect(contact.locator('span').nth(1)).toContainText('1980/01/01');
  await expect(p.locator('#memberRecordsOverview')).toContainText('狀態');
  await expect(p.locator('#memberRecordsOverview')).toContainText('＋ 發放');
  await p.getByRole('button',{name:'狀態'}).click(); await expect(p.locator('#memberModal')).toBeVisible();
  await p.keyboard.press('Escape'); await expect(p.locator('#memberModal')).toBeHidden(); await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await click(p,'memberRecordsOpenUsage');
  await expect(p.locator('#memberRecordsModal')).toBeHidden();
  await expect(p.locator('#memberUsagePanel')).toBeVisible();
  await expect(p.locator('#memberUsageSelect')).toBeEnabled();
  for(const filter of ['all','presence','pointCards','eventTickets','calendar','bookings']) {
    const b=p.locator('#memberUsagePanel [data-record-filter="'+filter+'"]');
    await b.click();
    await expect(b).toHaveAttribute('aria-selected','true');
  }
  await expect(p.locator('#memberUsageKind')).toHaveCount(0);
  await expect(p.locator('[data-record-filter="testAutomation"]')).toHaveCount(0);
  await expect(p.locator('#memberUsageSelect')).toBeEnabled();
  await expect.poll(()=>calls(info.fixture,'admin.members.list').some(c=>c.payload.memberKind==='real')).toBe(true);
  const selectedMemberId=await p.locator('#memberUsageSelect').evaluate(el=>el.options[1]?.value||'');
  expect(selectedMemberId).not.toBe('');
  await select(p,'memberUsageSelect',selectedMemberId);
  await expect(p.locator('#memberUsageSelectedLabel')).toContainText('·');
});
test('MEMBER_FORCE_LOGOUT — click revokes only the selected member and refreshes presence',async({page:p},info)=>{
  await openMember360(p);
  await expect(p.locator('#memberRecordsOverview').getByRole('button',{name:'強制下線',exact:true})).toHaveCount(0);
  await p.locator('#closeMemberRecordsModal').click();
  await p.locator('[data-action="force-logout"]').first().click();await expect.poll(()=>calls(info.fixture,'admin.member.force-logout').length).toBe(1);expect(info.fixture.members[0].isOnline).toBe(false);expect(info.fixture.members[1].isOnline).toBe(true);
});
test('MEMBER_TIERS — edit threshold, style and tier privileges, save and reload',async({page:p},info)=>{
  await click(p,'memberTierSettingsTab');
  const tierCards=p.locator('#tierSettingsForm .tier-combined-card');
  await expect(tierCards).toHaveCount(4);
  // AC448-BOTH-UI: the recipient's own rate applies in either direction, independently of companions.
  const rewardHelp=p.locator('#tierSettingsForm').locator('p').filter({hasText:'回饋好友時數'});
  await expect(rewardHelp).toBeVisible();
  await expect(rewardHelp).toContainText(/不論誰邀請誰.*本人預約活動專屬技師.*完成合格服務.*同店所有有效好友.*各自的階級比例.*不足 1 分鐘不計/);
  await expect(rewardHelp).toContainText(/好友同行加贈時數.*第二位起.*完成服務.*預約人.*設為 0.*不加贈/);
  await expect(rewardHelp).not.toContainText(/受邀好友|邀請人的階級|推薦人/);
  for(const [tierKey,suffix] of [['general','General'],['silver','Silver'],['gold','Gold'],['platinum','Platinum']]){
    const card=p.locator('#tierSettingsForm .tier-combined-card[data-tier-group="'+tierKey+'"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator('#tier'+suffix+'Minutes')).toHaveCount(1);
    await expect(card.locator('#tier'+suffix+'Style')).toHaveCount(1);
    await expect(card.locator('[data-tier-key="'+tierKey+'"][data-tier-perk]')).toHaveCount(9);
  }
  // AC447-UI: the two daily caps use the original keys, with a distinct blank and zero.
  const gold=p.locator('[data-tier-group="gold"]');
  const points=gold.getByLabel('每日最多使用集點卡票券數'),events=gold.getByLabel('每日最多使用活動票券數');
  await expect(points).toHaveValue('');
  await expect(events).toHaveValue('');
  for(const invalid of ['51','-1','1.5']){
    await points.fill(invalid);
    await click(p,'saveTierSettingsButton');
    await expect(p.locator('#tierSettingsFormMessage')).toContainText('0–50');
    expect(calls(info.fixture,'admin.member-tiers.save')).toHaveLength(0);
  }
  await points.fill('0');
  await events.fill('');
  await p.locator('[data-tier-group="general"]').getByLabel('每日最多使用活動票券數').fill('50');
  await fill(p,'tierSilverMinutes','120');
  await select(p,'tierSilverStyle','ocean');
  await expect(p.locator('[data-tier-style-preview="silver"]')).toHaveAttribute('data-style','ocean');
  for (const tier of ['general', 'silver', 'gold', 'platinum']) {
    const card=p.locator('[data-tier-group="'+tier+'"]');
    await expect(card.getByLabel('回饋好友時數（%）')).toHaveAttribute('data-tier-perk','friendBookingBonusPercent');
    await expect(card.getByLabel('好友同行加贈時數（%）')).toHaveAttribute('data-tier-perk','companionBookingBonusPercent');
  }
  const privileged = {
    pointTicketsPerUse:'4',
    eventTicketsPerDay:'3',
    maxOnlineBookingDays:'75',
    minOnlineBookingDays:'2',
    activityBonusPercent:'25',
    activityBonusPoints:'2',
    friendBookingBonusPercent:'33',
    companionBookingBonusPercent:'17',
  };
  for(const [key,value] of Object.entries(privileged))
    await p.locator('[data-tier-key="silver"][data-tier-perk="'+key+'"]').fill(value);
  const silverVisibility=p.locator('[data-tier-key="silver"][data-tier-perk="showMonthlyPrivileges"]');
  const goldVisibility=p.locator('[data-tier-key="gold"][data-tier-perk="showMonthlyPrivileges"]');
  await expect(silverVisibility).toBeChecked();
  await expect(goldVisibility).toBeChecked();
  await silverVisibility.uncheck();
  await click(p,'saveTierSettingsButton');
  await expect.poll(()=>calls(info.fixture,'admin.member-tiers.save').length).toBe(1);
  const saved=calls(info.fixture,'admin.member-tiers.save')[0].payload.tierSettings.find(t=>t.tierKey==='silver');
  for(const [key,value] of Object.entries(privileged))expect(saved[key]).toBe(Number(value));
  expect(saved.showMonthlyPrivileges).toBe(false);
  const tiers=calls(info.fixture,'admin.member-tiers.save')[0].payload.tierSettings;
  expect(tiers.find(t=>t.tierKey==='gold')).toMatchObject({pointTicketsPerUse:0,eventTicketsPerDay:null});
  expect(tiers.find(t=>t.tierKey==='general')).toMatchObject({pointTicketsPerUse:null,eventTicketsPerDay:50});
  expect(calls(info.fixture,'admin.member-tiers.save')[0].payload.tierSettings.find(t=>t.tierKey==='gold').showMonthlyPrivileges).toBe(true);
  await p.reload();await click(p,'memberTierSettingsTab');
  await expect(points).toHaveValue('0');
  await expect(events).toHaveValue('');
  await expect(p.locator('#tierSilverMinutes')).toHaveValue('120');
  await expect(p.locator('#tierSilverStyle')).toHaveValue('ocean');
  await expect(p.locator('[data-tier-key="silver"][data-tier-perk="pointTicketsPerUse"]')).toHaveValue('4');
  await expect(p.locator('[data-tier-key="silver"][data-tier-perk="eventTicketsPerDay"]')).toHaveValue('3');
  await expect(p.locator('[data-tier-key="silver"][data-tier-perk="friendBookingBonusPercent"]')).toHaveValue('33');
  await expect(p.locator('[data-tier-key="silver"][data-tier-perk="companionBookingBonusPercent"]')).toHaveValue('17');
  await expect(p.locator('[data-tier-key="silver"][data-tier-perk="showMonthlyPrivileges"]')).not.toBeChecked();
  await expect(p.locator('[data-tier-key="gold"][data-tier-perk="showMonthlyPrivileges"]')).toBeChecked();
  for(const [key,value] of Object.entries(privileged))
    await expect(p.locator('[data-tier-key="silver"][data-tier-perk="'+key+'"]')).toHaveValue(value);
});
test('AC-TIER-005 — tier-off admin skips grade thresholds, card styles and privilege setup, and re-enabling restores drafts',async({page:p},info)=>{
  const fixture=info.fixture;
  const saved=structuredClone(fixture.tierSettings);
  fixture.entitlements={membershipTiers:['general','silver','gold','platinum'],membershipTierEnabled:false,pointLotteryEnabled:true};
  await p.reload();
  await expect(p.locator('#memberTierSettingsTab')).toBeHidden();
  await expect(p.locator('#memberTierSettingsPanel')).toBeHidden();
  await expect(p.locator('#tierSettingsForm')).toBeHidden();
  await p.evaluate(()=>document.getElementById('tierSettingsForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(calls(fixture,'admin.member-tiers.save')).toHaveLength(0);
  await click(p,'eventsTab');
  await expect(p.locator('#eventTicketAllowedTiers')).toBeHidden();
  await click(p,'calendarTab');
  await click(p,'newCalendarItemButton');
  await expect(p.locator('#calendarItemForm')).toBeVisible();
  await expect(p.locator('#calendarItemType')).toBeHidden();
  await expect(p.locator('#calendarItemAllowedTiers')).toBeHidden();
  // This admin workspace deliberately hides the type selector; exercise the
  // internal type-change event without fabricating a visible user control.
  await p.evaluate(()=>{
    const type=document.getElementById('calendarItemType');
    type.value='holiday';
    type.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await expect(p.locator('#calendarItemBookingRules')).toBeHidden();
  await expect(p.locator('#calendarItemAllowedTiers')).toBeHidden();
  await p.evaluate(()=>{
    const type=document.getElementById('calendarItemType');
    type.value='event';
    type.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await expect(p.locator('#calendarItemBookingRules')).toBeVisible();
  await expect(p.locator('#calendarItemAllowedTiers')).toBeHidden();
  fixture.entitlements={...fixture.entitlements,membershipTierEnabled:true};
  await p.reload();
  await expect(p.locator('#memberTierSettingsTab')).toBeVisible();
  await click(p,'memberTierSettingsTab');
  await expect(p.locator('#tierSettingsForm')).toBeVisible();
  expect(fixture.tierSettings).toEqual(saved);
});

test('MEMBER_TERMS — draft create, edit, activate and active version becomes readonly',async({page:p},info)=>{
  await click(p,'memberTermsTab');await click(p,'termsNewDraft');await fill(p,'termsVersion','QA-2');await fill(p,'termsTitle','QA new terms');await fill(p,'termsSummary','QA summary');await fill(p,'termsBody','QA complete terms');await fill(p,'termsEffectiveAt','2026-10-04T12:00');await p.locator('label.terms-policy-card:has(#termsReconsent)').click();expect(await p.evaluate(()=>document.getElementById('termsReconsent').checked)).toBe(true);await click(p,'termsSave');
  await expect(p.locator('#termsId')).not.toHaveValue('');await fill(p,'termsSummary','QA edited');await click(p,'termsSave');await expect.poll(()=>calls(info.fixture,'admin.terms.draft.save').length).toBe(2);
  await click(p,'termsActivate');await expect(p.locator('#termsActiveVersion')).toHaveText('QA-2');await expect(p.locator('#termsBody')).toBeDisabled();expect(info.fixture.terms.filter(t=>t.status==='active')).toHaveLength(1);
});
test('MEMBER_PRESET — create, select, modify and archive message preset',async({page:p},info)=>{
  await click(p,'manageGrantMessagesButton');await click(p,'newMessagePresetButton');await fill(p,'messagePresetTitle','QA preset');await fill(p,'messagePresetBody','QA message');await click(p,'saveMessagePresetButton');await expect(p.locator('#messagePresetId')).not.toHaveValue('');
  await fill(p,'messagePresetBody','QA edited');await select(p,'messagePresetStatus','archived');await click(p,'saveMessagePresetButton');await expect.poll(()=>info.fixture.messagePresets[0]?.status).toBe('archived');await click(p,'closeMessagePresetModal');
});
for(const mode of ['immediate','scheduled','none'])test('MEMBER_GRANT_'+mode+' — Member 360 grant, multiple cards, service time and notification mode submit',async({page:p},info)=>{
  await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();await expect(p.locator('#grantModal')).toBeVisible();await p.locator('#grantStampsEnabled').check();await p.locator('[data-grant-point-field="cardId"]').selectOption('card-1');await p.locator('[data-grant-point-field="amount"]').fill('3');await click(p,'addGrantPointButton');await p.locator('[data-grant-point-row]').nth(1).locator('select').selectOption('card-2');await p.locator('[data-grant-point-row]').nth(1).locator('input').fill('2');
  await p.locator('#grantServiceTimeEnabled').check();await fill(p,'grantServiceTimeMinutes','60');await p.locator('input[name="grantNotificationMode"][value="'+mode+'"]').check();if(mode==='scheduled')await fill(p,'grantNotificationScheduledAt','2099-01-01T10:00');await click(p,'saveGrantButton');
  await expect(p.locator('#grantModal')).toBeHidden();expect(info.fixture.grants).toHaveLength(1);expect(info.fixture.grants[0].points).toHaveLength(2);expect(info.fixture.grants[0].notificationMode).toBe(mode);
});
test('POINT_CARD — full editor, rewards, style, expiry, save, archive and delete',async({page:p},info)=>{
  await openCard(p);await select(p,'cardStyle','peach');await expect(p.locator('[data-point-card-style-preview]')).toHaveAttribute('data-style','peach');await select(p,'cardExpiryMode','date');await fill(p,'cardExpiresOn','2099-12-31');await fill(p,'cardUsageMethod','QA earn');await fill(p,'cardUsageInstructions','QA use');await fill(p,'cardBenefitDescription','QA benefit');
  await click(p,'addRewardButton');await p.locator('#rewardRows [data-reward-row]').nth(1).locator('select[data-field="ticketTemplateId"]').selectOption('ticket-1');await p.locator('#rewardRows [data-field="thresholdStamps"]').nth(1).fill('10');await p.locator('#rewardRows [data-reward-row]').nth(1).locator('[data-remove-reward]').click();await click(p,'saveCardButton');await expect(p.locator('#cardId')).not.toHaveValue('');
  const id=await p.locator('#cardId').inputValue();await click(p,'archiveCardButton');await expect(p.locator('#cardStatus')).toHaveValue('archived');await click(p,'deleteCardButton');await expect(p.locator('#cardId')).toHaveValue('');expect(info.fixture.cards.some(c=>c.cardId===id)).toBe(false);
});
test('POINT_SORT — move card, persist order and reload',async({page:p},info)=>{
  await click(p,'cardsTab');await p.locator('[data-card-sort-move="up"]').nth(1).click();await click(p,'saveCardSortButton');await expect.poll(()=>calls(info.fixture,'admin.pointcards.reorder').length).toBe(1);await p.reload();await click(p,'cardsTab');await expect(p.locator('#cardListItems .card-list-item').first()).toContainText('QA card 2');await p.locator('[data-card-sort-move="down"]').first().click();await click(p,'saveCardSortButton');await expect.poll(()=>calls(info.fixture,'admin.pointcards.reorder').length).toBe(2);await p.reload();await click(p,'cardsTab');await expect(p.locator('#cardListItems .card-list-item').first()).toContainText('QA card 1');
});
for(const scope of ['points','event'])for(const limit of [0,2,50])test('LIMIT_'+scope+'_'+limit+' — save and reload usage limit',async({page:p},info)=>{
  const points=scope==='points';await click(p,points?'cardsTab':'eventsTab');const input=points?'globalMaxTicketsPerRedemption':'eventMaxTicketsPerDay';const button=points?'saveGlobalTicketSettingButton':'saveEventTicketSettingButton';await fill(p,input,limit);await click(p,button);await expect.poll(()=>calls(info.fixture,'admin.settings.save').length).toBe(1);await p.reload();await click(p,points?'cardsTab':'eventsTab');await expect(p.locator('#'+input)).toHaveValue(String(limit));
});
for(const type of ['coupon','lottery'])test('POINT_TEMPLATE_'+type+' — create, edit, archive and reload',async({page:p},info)=>{
  await click(p,'cardsTab');await click(p,'ticketSettingsTab');await click(p,'newTicketButton');await fill(p,'ticketTitle','QA template');await select(p,'ticketType',type);await fill(p,'ticketDescription','QA description');await fill(p,'ticketUsageMethod','QA usage');await fill(p,'ticketUsageInstructions','QA instructions');await select(p,'ticketStatus','draft');
  if(type==='lottery'){await p.locator('#ticketPrizeRows [data-field="ticketPrizeTitle"]').first().fill('QA prize');}
  await click(p,'saveTicketButton');await expect(p.locator('#ticketTemplateId')).not.toHaveValue('');
  // The returned ID precedes the final bootstrap. Wait for the save to finish
  // before editing again so that readback cannot replace the next draft.
  await expect(p.locator('#saveTicketButton')).toBeEnabled();
  await select(p,'ticketStatus','archived');await click(p,'saveTicketButton');await expect.poll(()=>info.fixture.tickets.find(t=>t.title==='QA template')?.status).toBe('archived');
});
test('POINT_TEMPLATE_DELETE — referenced template is blocked and unreferenced template is deletable',async({page:p},info)=>{
  await click(p,'cardsTab');await click(p,'ticketSettingsTab');
  await p.locator('[data-ticket-template-id="ticket-1"]').first().click();
  await expect(p.locator('#deleteTicketButton')).toBeVisible();
  await click(p,'deleteTicketButton');
  await expect(p.locator('#ticketFormMessage')).toContainText('仍被集點卡兌換節點引用');
  expect(info.fixture.tickets.some(t=>t.ticketTemplateId==='ticket-1')).toBe(true);
  await p.locator('#ticketEditorModal .editor-modal-close').click();
  await expect(p.locator('#ticketEditorModal')).toBeHidden();
  await click(p,'newTicketButton');
  await expect(p.locator('#deleteTicketButton')).toBeHidden();
  await fill(p,'ticketTitle','QA deletable template');await fill(p,'ticketDescription','QA description');
  await fill(p,'ticketUsageMethod','QA usage');await fill(p,'ticketUsageInstructions','QA instructions');
  await select(p,'ticketStatus','draft');await click(p,'saveTicketButton');
  // Saving is asynchronous; ensure the server-generated template ID is in the form.
  await expect(p.locator('#ticketTemplateId')).not.toHaveValue('');
  const id=await p.locator('#ticketTemplateId').inputValue();
  await expect(p.locator('#deleteTicketButton')).toBeEnabled();
  await click(p,'deleteTicketButton');
  await expect(p.locator('#ticketTemplateId')).toHaveValue('');
  expect(info.fixture.tickets.some(t=>t.ticketTemplateId===id)).toBe(false);
  expect(calls(info.fixture,'admin.tickets.delete')).toHaveLength(2);
});
for(const type of ['coupon','referral','membership_join','lottery'])test('EVENT_'+type+' — audience, quota, date, create, edit and delete',async({page:p},info)=>{
  await openEvent(p,type);await p.locator('#eventTicketAllowedTiers [data-audience-preset="gold-plus"]').click();await fill(p,'eventTicketStartsOn',today());await fill(p,'eventTicketEndsOn','2099-12-31');await fill(p,'eventTicketQuota','10');
  if(type==='lottery')await p.locator('#eventTicketPrizeRows [data-field="eventTicketPrizeTitle"]').first().fill('QA prize');
  await click(p,'saveEventTicketButton');await expect(p.locator('#eventTicketId')).not.toHaveValue('');await fill(p,'eventTicketTitle','QA edited event');await select(p,'eventTicketStatus','archived');await click(p,'saveEventTicketButton');await expect.poll(()=>info.fixture.eventTickets[0]?.title).toBe('QA edited event');expect(info.fixture.eventTickets[0].allowedTierKeys).toEqual(['gold','platinum']);await click(p,'deleteEventTicketButton');await expect(p.locator('#eventTicketId')).toHaveValue('');expect(info.fixture.eventTickets).toHaveLength(0);
});
for(const [schedule,expiry] of [['birthday_month','month_end'],['weekly','week_end'],['monthly','days_after_issue'],['yearly','fixed_date']])test('FIXED_'+schedule+' — schedule, expiry, calendar, notify, save, run and delete',async({page:p},info)=>{
  await openEvent(p,'fixed');await select(p,'fixedTicketScheduleType',schedule);if(schedule==='yearly')await select(p,'fixedTicketScheduleMonth','12');if(['monthly','yearly'].includes(schedule))await fill(p,'fixedTicketScheduleDay','15');if(schedule==='weekly')await select(p,'fixedTicketScheduleWeekday','3');await select(p,'fixedTicketExpiryMode',expiry);if(expiry==='days_after_issue')await fill(p,'fixedTicketExpiryDays','14');if(expiry==='fixed_date')await fill(p,'fixedTicketExpiryDate','2099-12-31');await p.locator('#fixedTicketNotifyLine').uncheck();await p.locator('#fixedTicketCalendarEnabled').check();await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.templates.length).toBe(1);expect(info.fixture.templates[0]).toMatchObject({scheduleType:schedule,expiryMode:expiry,notifyLine:false,calendarEnabled:true});await click(p,'fixedTicketRunButton');await expect.poll(()=>calls(info.fixture,'admin.fixed-tickets.run').length).toBe(1);await click(p,'deleteEventTicketButton');await expect.poll(()=>info.fixture.templates.length).toBe(0);await expect(p.locator('#saveEventTicketButton')).toBeEnabled();await p.locator('#eventTicketEditorModal .editor-modal-close').click();await click(p,'newEventTicketButton');await expect(p.locator('#saveEventTicketButton')).toBeEnabled();
});
test('CALENDAR_NAV — previous, next, today and day view opens scoped editor',async({page:p})=>{
  await click(p,'calendarTab');const title=await p.locator('#adminCalendarMonthTitle').textContent();await click(p,'adminCalendarNextMonthButton');await expect(p.locator('#adminCalendarMonthTitle')).not.toHaveText(title);await click(p,'adminCalendarPreviousMonthButton');await expect(p.locator('#adminCalendarMonthTitle')).toHaveText(title);await click(p,'adminCalendarPreviousMonthButton');await click(p,'adminCalendarTodayButton');await expect(p.locator('#adminCalendarMonthTitle')).toHaveText(title);await p.locator('[data-admin-calendar-date]').first().click();await createOnCalendarDay(p,'adminCalendarGrid','activity');await expect(p.locator('#calendarEditorModal')).toBeVisible();
});
test('CALENDAR_holiday — legacy holidays remain stored without an edit or creation entry',async({page:p},info)=>{
  const holiday={calendarItemId:'legacy-holiday-journey',itemType:'holiday',title:'QA 既有休假',status:'active',startsOn:today(),endsOn:today(),updatedAt:version};
  info.fixture.calendarItems.push(holiday);
  await p.reload();
  await expect(p.locator('#adminView')).toBeVisible();
  await click(p,'bookingTab');
  await expect(p.locator('#bookingPanel [data-calendar-add], #bookingStoreHolidayCreate')).toHaveCount(0);
  await expect(p.locator('#bookingStoreHolidays, [data-booking-calendar-holiday-id]')).toHaveCount(0);
  expect(info.fixture.calendarItems.some(row => row.calendarItemId === holiday.calendarItemId && row.status === holiday.status)).toBe(true);
});
for(const type of ['event'])test('CALENDAR_'+type+' — create, date range, audience, link, edit and delete',async({page:p},info)=>{
  await openCalendar(p,type);await fill(p,'calendarItemEndsOn',today());if(type==='event'){await p.locator('#calendarItemAllowedTiers input[value="general"]').uncheck();await p.locator('#calendarItemAllowedTiers input[value="silver"]').uncheck();await select(p,'calendarItemVisibilityPolicy','higher_preview');await fill(p,'calendarItemLinkLabel','QA link');await fill(p,'calendarItemLinkUrl','https://example.test/qa');}
  await click(p,'saveCalendarItemButton');await expect(p.locator('#calendarItemId')).not.toHaveValue('');await expect(p.locator('#saveCalendarItemButton')).toBeEnabled();await fill(p,'calendarItemTitle','QA calendar edited');await click(p,'saveCalendarItemButton');await expect.poll(()=>info.fixture.calendarItems[0]?.title).toBe('QA calendar edited');expect(info.fixture.calendarItems[0].visibilityPolicy).toBe(type==='event'?'higher_preview':'eligible_only');await click(p,'deleteCalendarItemButton');await expect(p.locator('#calendarItemId')).toHaveValue('');expect(info.fixture.calendarItems).toHaveLength(0);
});
test('RETIRED_CENTER — the removed panel is absent and eight top tabs remain ordered',async({page:p},info)=>{
  await expect(p.locator('#operationsHubTab, #operationsHubPanel, [data-integration-view-tab], [data-integration-target]')).toHaveCount(0);
  await expect(p.locator('#bookingTab')).toHaveCount(1);
  const order=await p.evaluate(()=>Array.from(document.querySelectorAll('#adminView .surface-nav > button[role="tab"]'),node=>node.id));
  // DOM fixtures run in a separate JS realm; normalize only the array prototype.
  expect([...order]).toEqual(['membersTab','cardsTab','eventsTab','calendarTab','bookingTab','technicianTab','lineSettingsTab','clientPageTitleTab']);
  expect(calls(info.fixture,'admin.integration-overview')).toHaveLength(0);
});

test('MOBILE_SURFACE_NAV — 390px feature tabs swipe in one row and unscoped title stays unavailable', async ({page:p}) => {
  const nav=p.locator('#adminView > .surface-nav');
  await expect(nav).toBeVisible();
  if(typeof p.setViewportSize==='function'){
    // Chromium owns real CSS geometry, touch-scroll behavior and browser scrolling.
    await p.setViewportSize({width:390,height:844});
    const layout=await nav.evaluate(node=>{
      const style=getComputedStyle(node);
      const items=[...node.querySelectorAll('button[role="tab"]')].filter(tab=>getComputedStyle(tab).display!=='none');
      const tops=items.map(tab=>tab.getBoundingClientRect().top);
      return {
        display:style.display,wrap:style.flexWrap,overflowX:style.overflowX,
        topSpread:tops.length?Math.max(...tops)-Math.min(...tops):0,
        scrollWidth:node.scrollWidth,clientWidth:node.clientWidth
      };
    });
    expect(layout.display).toBe('flex');
    expect(layout.wrap).toBe('nowrap');
    expect(layout.overflowX).toBe('auto');
    expect(layout.topSpread).toBeLessThan(3);
    expect(layout.scrollWidth).toBeGreaterThan(layout.clientWidth);
    await nav.evaluate(node=>{node.scrollLeft=node.scrollWidth;});
    await expect.poll(()=>nav.evaluate(node=>node.scrollLeft)).toBeGreaterThan(0);
  }else{
    // The parallel JSDOM runner does not implement CSS layout or setViewportSize:
    // validate the DOM/tab contract and the real stylesheet instead of skipping.
    const css=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../../admin/ui-polish-responsive.css'),'utf8');
    const mobile=css.slice(css.indexOf('/* Mobile surface navigation'));
    expect(mobile.includes('flex-wrap: nowrap')).toBe(true);
    expect(mobile.includes('overflow-x: auto')).toBe(true);
    const tabs=await p.evaluate(()=>Array.from(document.querySelectorAll('#adminView .surface-nav > button[role="tab"]'),node=>node.id));
    expect(tabs.includes('clientPageTitleTab')).toBe(true);
  }
  await expect(p.locator('#clientPageTitleTab')).toBeHidden();
  await expect(p.locator('#clientPageTitleShortcut')).toBeHidden();
  await click(p,'cardsTab');
  await expect(p.locator('#cardsPanel')).toBeVisible();
  await expect(p.locator('#clientPageTitleShortcut')).toBeHidden();
});

test('TITLE_BOOKING_EXCLUSIVE — booking and title panels never overlap on repeated navigation',async({page:p})=>{
  const titleTab=p.locator('#clientPageTitleTab'),titlePanel=p.locator('#clientPageTitleShortcut');
  const bookingTab=p.locator('#bookingTab'),bookingPanel=p.locator('#bookingPanel');
  // The isolated fixture has no approved merchant. Enable only the test's
  // navigation control; backend title-save authorization is tested separately.
  await p.evaluate(()=>{
    const tab=document.getElementById('clientPageTitleTab');
    tab.hidden=false;tab.disabled=false;tab.dataset.businessAllowed='true';
  });
  await titleTab.click();
  await expect(titleTab).toHaveAttribute('aria-selected','true');
  await expect(titlePanel).toBeVisible();
  await expect(bookingTab).toHaveAttribute('aria-selected','false');
  await expect(bookingPanel).toBeHidden();

  await bookingTab.click();
  await expect(bookingTab).toHaveAttribute('aria-selected','true');
  await expect(bookingPanel).toBeVisible();
  await expect(titleTab).toHaveAttribute('aria-selected','false');
  await expect(titlePanel).toBeHidden();

  await titleTab.click();
  await expect(titlePanel).toBeVisible();
  await expect(titleTab).toHaveAttribute('aria-selected','true');
  await expect(bookingPanel).toBeHidden();
  await expect(bookingTab).toHaveAttribute('aria-selected','false');
});

for(const [target,tab,panel] of [
  ['member-grant','membersTab','membersPanel'],
  ['booking-services','bookingTab','bookingAdminServicesPanel'],
  ['events','eventsTab','eventsPanel'],
  ['booking-queue','bookingTab','bookingAdminQueuePanel'],
  ['member-activities','calendarTab','calendarPanel'],
  ['fixed-new','eventsTab','eventsPanel'],
  ['birthday-fixed-new','eventsTab','eventsPanel']
])test('RETIRED_CENTER_DEST_'+target+' — the original feature is accessible without the removed shortcuts',async({page:p},info)=>{
  if(target==='booking-services')await booking(p,'bookingAdminServicesSubtab');
  else if(target==='booking-queue')await booking(p,'bookingAdminQueueSubtab');
  else await click(p,tab);
  await expect(p.locator('#'+panel)).toBeVisible();
  if(target==='member-grant')await expect(p.locator('#memberTableBody')).toBeVisible();
  if(target==='member-activities'){await expect(p.locator('#adminCalendarGrid')).toBeVisible();await expect(p.locator('#calendarBatchRows')).toHaveCount(0);}
  if(target.endsWith('fixed-new')){
    await click(p,'newEventTicketButton');
    await expect(p.locator('#eventTicketEditorModal')).toBeVisible();
  }
  await expect(p.locator('#operationsHubTab, #operationsHubPanel')).toHaveCount(0);
  expect(calls(info.fixture,'admin.integration-overview')).toHaveLength(0);
});

module.exports={booking,click,fill,select,openEvent,openCard,openCalendar};

test('CALENDAR_SCOPE_DATE_CREATE — three exclusive admin calendar views with date-first creation',async({page:p},info)=>{
  await click(p,'calendarTab');
  await expect(p.locator('#calendarBatchRows, [data-admin-calendar-date-select], [data-admin-calendar-item-select]')).toHaveCount(0);
  await p.locator('#adminCalendarGrid [data-admin-calendar-date]').first().click();
  await createOnCalendarDay(p,'adminCalendarGrid','activity');
  await expect(p.locator('#calendarEditorModal')).toBeVisible();
  const activityDate=await p.locator('#calendarItemStartsOn').inputValue();
  expect(activityDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await p.locator('#calendarEditorModal .editor-modal-close').click();

  await click(p,'eventsTab');
  const ticketGrid=p.locator('#eventTicketCalendarGrid');
  await expect(ticketGrid).toBeVisible();
  await expect(ticketGrid.locator('[data-admin-calendar-item-id], [data-booking-calendar-id]')).toHaveCount(0);
  await ticketGrid.locator('[data-ticket-calendar-date]').first().click();
  await createOnCalendarDay(p,'eventTicketCalendarGrid','ticket');
  await expect(p.locator('#eventTicketEditorModal')).toBeVisible();
  expect(await p.locator('#eventTicketStartsOn').inputValue()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await p.locator('#eventTicketEditorModal .editor-modal-close').click();

  await booking(p,'bookingAdminQueueSubtab');
  const bookingGrid=p.locator('#bookingOverviewCalendarGrid');
  await expect(bookingGrid).toBeVisible();
  await expect(bookingGrid.locator('[data-ticket-calendar-item-id], [data-admin-calendar-item-id]')).toHaveCount(0);
  expect(calls(info.fixture,'admin.calendar-items.batch')).toHaveLength(0);
});

// Same synthetic merchant order as member booking: manually ordered types,
 // prices intentionally differ from catalog insertion/title order.
function seedServiceDisplayOrder(fixture) {
  fixture.serviceTypes=[
    {id:'type-foot',name:'Foot',sortOrder:0,updatedAt:version},
    {id:'type-body',name:'Body',sortOrder:1,updatedAt:version},
  ];
  fixture.services.push({serviceId:'service-3',title:'QA Foot service',serviceType:'Foot',
    durationMinutes:25,priceAmount:100,isActive:true,updatedAt:version,rewardRules:[]},
   {serviceId:'service-budget',title:'Z budget service',serviceType:'Body',
    durationMinutes:20,priceAmount:50,isActive:true,updatedAt:version,rewardRules:[]});
}
async function assertServiceDisplayOrder(root,{selected=false}={}) {
  const names=await root.evaluate(el=>[...el.querySelectorAll('.service-type-group')].map(x=>x.getAttribute('aria-label')));
  expect(Array.from(names)).toEqual(['Foot服務','Body服務']);
  if(!selected){
    const body=root.locator('[aria-label="Body服務"]');
    const labels=await body.evaluate(el=>[...el.querySelectorAll('button.service-add-button')]
      .filter(x=>!x.closest('[hidden]:not(.service-picker)')).map(x=>x.getAttribute('aria-label')));
    expect(labels[0]).toBe('增加 Z budget service');
  }
}
test('BOOKING_PHONE_SELECTION_MOVE — narrow screen moves a selected service out of its catalogue', async ({page:p},info) => {
  // The shared DOM integration lane has no physical viewport; Chromium covers the narrow layout.
  await p.setViewportSize?.({width:375,height:812});
  seedServiceDisplayOrder(info.fixture);
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form = p.locator('[data-phone-booking-form]');
  await assertServiceDisplayOrder(form.locator('.service-picker-fieldset'));
  const body = form.locator('.service-picker-fieldset .booking-phone-service-group[aria-label="Body服務"]');
  const foot = form.locator('.service-picker-fieldset .booking-phone-service-group[aria-label="Foot服務"]');
  const open=async group=>{const trigger=group.locator('.service-category-trigger');if(typeof p.setViewportSize==='function'&&await trigger.isVisible()&&await trigger.getAttribute('aria-expanded')==='false')await trigger.click();};
  await open(body);
  await body.locator('button[aria-label="增加 QA service"]').click();
  await open(foot);
  await foot.locator('button[aria-label="增加 QA Foot service"]').click();
  await expect(foot).toBeHidden();
  const selectedTitles = () => form.evaluate(el => Array.from(el.querySelectorAll('.booking-phone-selected-item strong'),
    title => title.textContent).join('|'));
  await expect.poll(selectedTitles).toBe('QA Foot service|QA service');
  await open(body);
  await expect(body.locator('button[aria-label="增加 QA second service"]')).toBeVisible();
  await form.locator('button[aria-label="移除 QA Foot service"]').click();
  await open(foot);
  await expect(foot.locator('button[aria-label="增加 QA Foot service"]')).toBeVisible();
  await expect.poll(selectedTitles).toBe('QA service');
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC-ADMIN-REGISTER-001 — admin can register a reservation without the customer surname',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:844});
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await form.locator('[data-phone-date]').fill(date);
  const category=form.locator('.service-category-trigger');
  await expect(category).toHaveAttribute('aria-expanded','false');
  if(typeof p.setViewportSize==='function'){
    await expect(form.getByRole('button',{name:'增加 QA service',exact:true})).toBeHidden();
    await category.click();
  }
  await form.locator('button[aria-label="增加 QA service"]').click();
  await expect(form.locator('.selected-service-fieldset')).toContainText('QA service');
  const slot=form.locator('.booking-phone-slot').filter({hasText:'10:00'});
  await expect(slot).toBeEnabled();
  await slot.click();
  await expect(form.locator('[data-phone-surname]')).toHaveValue('');
  await form.getByRole('button',{name:'確認登記'}).click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const writes=calls(info.fixture,'admin.booking.phone.create');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload.contactSurname).toBe('');
  expect(info.fixture.bookings.filter(row=>row.bookingSource==='phone')).toHaveLength(1);
});

test('AC-ADMIN-REGISTER-002 — an admin confirms a duplicate service type without replacing the original',async({page:p},info)=>{
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  await form.locator('[data-phone-date]').fill(date);
  const addSecond=form.locator('button[aria-label="增加 QA second service"]');
  const selected=form.locator('.booking-phone-selected-item strong');
  await form.locator('button[aria-label="增加 QA service"]').click();
  await expect(form.locator('.booking-phone-slot').filter({hasText:'10:00'})).toBeEnabled();
  const previews=calls(info.fixture,'admin.booking.phone.slots').length;
  await addSecond.click();
  await expect(form.locator('[data-phone-service-message]')).toContainText('相同類型');
  const cancel=form.getByRole('button',{name:'取消加入',exact:true});
  await expect(cancel).toBeVisible();
  await expect(selected).toHaveCount(1);
  await expect(selected.nth(0)).toHaveText('QA service');
  expect(calls(info.fixture,'admin.booking.phone.slots')).toHaveLength(previews);
  await cancel.click();
  await expect(selected).toHaveCount(1);
  await expect(selected.nth(0)).toHaveText('QA service');
  expect(calls(info.fixture,'admin.booking.phone.slots')).toHaveLength(previews);
  await addSecond.click();
  await form.getByRole('button',{name:'仍要加入',exact:true}).click();
  await expect(selected).toHaveCount(2);
  await expect(selected.nth(0)).toHaveText('QA service');
  await expect(selected.nth(1)).toHaveText('QA second service');
  await expect.poll(()=>calls(info.fixture,'admin.booking.phone.slots').at(-1)?.payload?.items).toEqual([
    {serviceId:'service-1',quantity:1},{serviceId:'service-2',quantity:1},
  ]);
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC-ADMIN-REGISTER-003 — first person defaults to primary while another can still choose onsite',async({page:p},info)=>{
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',
    maxPartySize:2,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true,
  });
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await form.locator('[data-phone-date]').fill(date);
  await form.locator('[data-phone-participant="1"] button[aria-label="增加 QA service"]').click();
  await form.getByRole('button',{name:'新增預約人',exact:true}).click();
  const people=form.locator('[data-phone-participant]');
  await expect(people).toHaveCount(2);
  const first=people.nth(0).locator('[data-phone-technician]');
  const second=people.nth(1).locator('[data-phone-technician]');
  await expect(first).toHaveValue('tech-1');
  await expect(second.locator('option').filter({hasText:/^現場安排$/})).toHaveCount(1);
  await expect(second).toBeDisabled();
  await people.nth(1).locator('[data-phone-focus="gender"]').selectOption('male');
  await second.selectOption('$onsite');
  await expect(first).toHaveValue('tech-1');
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC-ADMIN-REGISTER-007 — waits for technician configuration before opening registration',async({page:p},info)=>{
  if (!p.mouse?.wheel) return;
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:false,primaryTechnicianId:'tech-1',maxPartySize:2,
  });
  await booking(p,'bookingAdminQueueSubtab');
  info.fixture.settings.primaryTechnicianId='tech-2';
  let release;
  info.phoneResourceGate=new Promise(resolve=>{release=resolve;});
  try {
    await p.evaluate(()=>window.dispatchEvent(new Event('member-admin:frontdesk-rejection-settings-updated')));
    const register=p.locator('#bookingAdminPhoneCreateButton');
    await expect(p.locator('#bookingAdminSyncStatus')).toContainText('同步預約資料中');
    await expect(register).toBeDisabled({timeout:1200});
    release();
    await expect(register).toBeEnabled();
    await register.click();
    const first=p.locator('[data-phone-participant="1"] [data-phone-technician]');
    await expect(first).toHaveValue('tech-2');
    await expect(first.locator('option:checked')).toContainText('活動專屬技師');
    await first.selectOption('tech-1');
    await expect(first).toHaveValue('tech-1');
    expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
  } finally { release(); }
});

test('AC-ADMIN-REGISTER-006 — each guest chooses services directly in their own card',async({page:p},info)=>{
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',
    maxPartySize:2,allowMemberOnsiteGeneral:true,
  });
  await p.setViewportSize?.({width:375,height:780});
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  const first=form.locator('[data-phone-participant="1"]');
  const next=form.getByRole('button',{name:'新增預約人',exact:true});
  await expect(first.locator('[data-phone-salutation]')).toBeVisible({timeout:1000});
  await expect(first.locator('[data-phone-technician]')).toHaveValue('tech-1');
  await expect(form).not.toContainText('同類型可以加入不同項目；加入前會再確認。');
  await expect(next).toBeDisabled();
  const available = first.locator('.service-picker-fieldset');
  const selected = first.locator('.selected-service-fieldset');
  await expect(available.locator('legend')).toHaveText('可選預約項目');
  await expect(selected.locator('legend')).toHaveText('目前選擇');
  const addService = available.locator('button.service-add-button[aria-label="增加 QA service"]');
  const categoryTrigger = available.locator('button.service-category-trigger');
  if (p.mouse?.wheel) {
    await expect(categoryTrigger).toBeVisible();
    await expect(categoryTrigger).toHaveAttribute('aria-expanded','false');
    await expect(addService).toBeHidden();
    await categoryTrigger.click();
    await expect(categoryTrigger).toHaveAttribute('aria-expanded','true');
  }
  await addService.click();
  const selectedGroup = selected.locator('.service-type-group');
  await expect(selectedGroup).toHaveCount(1);
  await expect(selectedGroup.locator('strong').first()).toHaveText('Body（1）');
  if (p.mouse?.wheel) {
    await expect(categoryTrigger).toHaveText(/Body（1）/);
    // The member palette tints the guest, not the category's entire surface.
    const remainingAdd = available.locator('.service-choice:not([hidden]) .service-add-button');
    await expect(remainingAdd.first()).toHaveCSS('background-color','rgba(131, 113, 94, 0.18)');
    const palette=await selectedGroup.evaluate(section=>{
      const card=section.closest('[data-phone-participant]');
      const remove=section.querySelector('.selected-service-remove');
      const add=card.querySelector('.service-choice:not([hidden]) .service-add-button');
      const group=getComputedStyle(section);
      return { card:getComputedStyle(card).backgroundColor, group:group.backgroundColor,
        accent:group.borderInlineStartColor, remove:getComputedStyle(remove).backgroundColor,
        add:getComputedStyle(add).backgroundColor, buttonFits:add.scrollWidth<=add.clientWidth };
    });
    expect(palette.card).toBe('rgba(131, 113, 94, 0.16)');
    expect(palette.group).toBe('rgba(0, 0, 0, 0)');
    expect(palette.accent).not.toBe(palette.group);
    expect(palette.remove).not.toBe(palette.add);
    expect(palette.buttonFits).toBe(true);
  }
  await expect(addService).not.toBeVisible();
  await selectedGroup.locator('button.selected-service-remove[aria-label="移除 QA service"]').click();
  await expect(addService).toBeVisible();
  await expect(next).toBeDisabled();
  await addService.click();
  await expect(next).toBeEnabled();
  await next.click();
  const second=form.locator('[data-phone-participant="2"]');
  await second.locator('[data-phone-focus="gender"]').selectOption('male');
  await second.locator('[data-phone-technician]').selectOption('$onsite');
  if (p.mouse?.wheel) {
    const secondCategory = second.locator('button.service-category-trigger');
    await expect(categoryTrigger).toHaveAttribute('aria-expanded','true');
    await expect(secondCategory).toHaveAttribute('aria-expanded','false');
    await secondCategory.click();
    await secondCategory.press('Escape');
    await expect(secondCategory).toHaveAttribute('aria-expanded','false');
    await expect(form).toBeVisible();
    await expect(secondCategory).toBeFocused();
    await secondCategory.click();
  }
  await second.locator('button[aria-label="增加 QA service"]').click();
  await expect(first.locator('[data-phone-selected-list]')).toContainText('QA service');
  await expect(second.locator('[data-phone-selected-list]')).toContainText('QA service');
  await expect(next).toBeDisabled();
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC-ADMIN-REGISTER-005 — per-person choices are written together and survive the admin refresh',async({page:p},info)=>{
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',
    maxPartySize:2,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true,
  });
  info.fixture.technicians[0].gender='male';
  info.fixture.technicians[1].gender='female';
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  info.fixture.services[1].durationMinutes=45;
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  // Chromium verifies narrow layout; the DOM runner replays the same form interactions.
  await p.setViewportSize?.({width:375,height:780});
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await form.locator('[data-phone-date]').fill(date);
  if (p.mouse?.wheel) await form.locator('[data-phone-participant="1"] .service-category-trigger').click();
  await form.locator('button[aria-label="增加 QA service"]').click();
  await form.getByRole('button',{name:'新增預約人',exact:true}).click();
  const second=form.locator('[data-phone-participant]').nth(1);
  const checkMissed = async (field, prompt) => {
    if (!p.mouse?.wheel) return;
    const card=p.locator('#bookingAdminCrudModal .booking-admin-modal-card');
    const notice=form.locator('.booking-required-scroll-notice');
    await field.evaluate(el=>{
      const scroller=el.closest('.booking-admin-modal-card');
      document.activeElement?.blur();
      scroller.scrollTop+=el.getBoundingClientRect().top-scroller.getBoundingClientRect().top-85;
    });
    await expect(notice).toHaveCount(0);
    await expect(field).toBeInViewport();
    const bounds=await card.boundingBox();
    await p.mouse.move(bounds.x+bounds.width-24,bounds.y+60);
    await p.mouse.wheel(0,650);
    await expect(notice).toHaveText(prompt);
    await expect(field).toBeInViewport();
    expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
  };
  // This journey also runs in the DOM harness, without native combobox role lookup.
  const gender=second.locator('select[aria-label="第 2 位預約人的性別"]');
  const staff=second.locator('[data-phone-technician]');
  await expect(staff).toBeDisabled();
  await expect(second.locator('.service-picker-fieldset')).toHaveAttribute('disabled','');
  if (p.mouse?.wheel) await expect(second.locator('button[aria-label="增加 QA service"]')).toBeDisabled();
  await checkMissed(gender,/第 2 位.*性別/);
  await gender.selectOption('female');
  await expect(staff).toBeEnabled();
  await expect(second.locator('.service-picker-fieldset')).not.toHaveAttribute('disabled','');
  if (p.mouse?.wheel) await expect(second.locator('button[aria-label="增加 QA service"]')).toBeEnabled();
  await checkMissed(staff,/第 2 位.*技師/);
  await staff.selectOption('$onsite');
  const serviceField=second.locator('.service-picker-fieldset');
  await checkMissed(serviceField,/第 2 位.*服務項目/);
  if (p.mouse?.wheel) {
    await expect(serviceField).toHaveClass(/booking-required-field-outline/);
    await expect(serviceField).toHaveCSS('animation-name','booking-required-field-pulse');
    await expect(form.locator('.booking-required-scroll-notice')).toHaveCSS('background-color','rgb(255, 241, 206)');
  }
  if (p.mouse?.wheel) await second.locator('.service-category-trigger').click();
  await second.locator('button[aria-label="增加 QA second service"]').click();
  await expect(second.locator('[data-phone-technician] option:checked')).toHaveText('現場安排女技師');
  await expect(second.locator('[data-phone-technician] option').filter({hasText:/QA primary/})).toHaveCount(0);
  await expect(form.locator('[data-phone-duration]')).toContainText('55 分鐘');
  const slot=form.locator('button[aria-label="09:00–09:55，可選擇"]');
  await expect(slot).toBeEnabled();
  await slot.click();
  await form.getByRole('button',{name:'確認登記',exact:true}).click();
  await expect(form).toBeHidden();
  const submissions=calls(info.fixture,'admin.booking.phone.create');
  expect(submissions).toHaveLength(1);
  expect(submissions[0].payload.participants).toEqual([
   {gender:'male',technicianId:'tech-1',items:[{serviceId:'service-1',quantity:1}]},
   {gender:'female',technicianId:null,items:[{serviceId:'service-2',quantity:1}]},
  ]);
  const created=info.fixture.bookings.find(b=>b.requestId===submissions[0].payload.requestId);
  await p.locator('[data-booking-filter="confirmed"]').click();
  await expect(p.locator('[data-booking-id="'+created.bookingId+'"]')).toBeVisible();
  const card=p.locator('[data-booking-id="'+created.bookingId+'"]');
  await card.locator('summary.booking-general-compact-summary').click();
  await expect(card).toContainText('QA primary');
  await expect(card).toContainText('管理端登記 · 已指定技師');
  expect(info.fixture.groups[created.bookingId].participants[1].technicianId).toBe(null);
});

for(const width of [320,390,768,1280]) test('AC-ADMIN-DATE-WIDTH-BOOKING-'+width+' — date aligns with adjacent booking sections',async({page:p})=>{
  const realBrowser=typeof p.setViewportSize==='function';
  if(realBrowser) await p.setViewportSize({width,height:760});
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const date=p.locator('[data-phone-date]');
  await expect(date).toBeVisible();
  await expect(date).toHaveAttribute('type','date');
  // The DOM replay can verify native controls, but only Playwright has geometry.
  if(!realBrowser) return;
  const measures=await date.evaluate(input=>{
    const row=input.closest('label');
    const rect=node=>node.getBoundingClientRect();
    const control=rect(input);
    const siblings=[row.previousElementSibling,row.nextElementSibling];
    return {
      edges:siblings.map(node=>({left:Math.abs(control.left-rect(node).left),right:Math.abs(control.right-rect(node).right)})),
      height:control.height,
    };
  });
  expect(measures.edges.every(edge=>edge.left<=1 && edge.right<=1),JSON.stringify(measures)).toBe(true);
  expect(measures.height).toBeGreaterThanOrEqual(44);
});

for(const width of [320,390,768,1280]) for(const kind of ['ticket','activity']) {
  test('AC-ADMIN-DATE-WIDTH-'+kind.toUpperCase()+'-'+width+' — date fields align with their picker buttons',async({page:p})=>{
    const realBrowser=typeof p.setViewportSize==='function';
    if(realBrowser) await p.setViewportSize({width,height:760});
    if(kind==='ticket') await openEvent(p);
    else await openCalendar(p,'event');
    const prefix=kind==='ticket'?'eventTicket':'calendarItem';
    const start=p.locator('#'+prefix+'StartsOn');
    const end=p.locator('#'+prefix+'EndsOn');
    await start.fill(today());
    await end.fill('');
    await expect(start).toHaveValue(today());
    await expect(end).toHaveValue('');
    if(!realBrowser) return;
    for(const date of [start,end]){
      const marks=await date.evaluate(input=>{
        const box=input.getBoundingClientRect();
        const shell=input.closest('.date-input-shell').getBoundingClientRect();
        const button=input.parentElement.querySelector('.date-picker-button').getBoundingClientRect();
        return {fieldLeft:box.left,fieldRight:box.right,shellLeft:shell.left,shellRight:shell.right,
          pickerLeft:button.left,pickerRight:button.right,stacked:button.top>=box.bottom-1};
      });
      expect(marks.fieldLeft,JSON.stringify(marks)).toBeGreaterThanOrEqual(marks.shellLeft-1);
      expect(marks.fieldRight,JSON.stringify(marks)).toBeLessThanOrEqual(marks.shellRight+1);
      if(marks.stacked){
        expect(Math.abs(marks.fieldLeft-marks.pickerLeft)).toBeLessThanOrEqual(1);
        expect(Math.abs(marks.fieldRight-marks.pickerRight)).toBeLessThanOrEqual(1);
      }
    }
  });
}

for(const kind of ['booking','ticket','activity']){
  test('AC-ADMIN-DATE-PADDING-'+kind.toUpperCase()+' — native date host avoids the iOS padded-width trigger',async({page:p})=>{
    const realBrowser=typeof p.setViewportSize==='function';
    if(realBrowser) await p.setViewportSize({width:390,height:760});
    if(kind==='booking'){
      await booking(p,'bookingAdminQueueSubtab');
      await click(p,'bookingAdminPhoneCreateButton');
    }else if(kind==='ticket') await openEvent(p);
    else await openCalendar(p,'event');
    const selector={
      booking:'[data-phone-date]',
      ticket:'#eventTicketStartsOn, #eventTicketEndsOn',
      activity:'#calendarItemStartsOn, #calendarItemEndsOn',
    }[kind];
    const dates=p.locator(selector);
    const count=kind==='booking'?1:2;
    await expect(dates).toHaveCount(count);
    for(let index=0;index<count;index++){
      const date=dates.nth(index);
      await expect(date).toBeVisible();
      await expect(date).toHaveAttribute('type','date');
      if(!realBrowser) continue;
      // iOS WebKit #301648 miscalculates the outer width when padding
      // belongs to the native date control. Geometry is asserted separately.
      await expect(date).toHaveCSS('padding-left','0px');
      await expect(date).toHaveCSS('padding-right','0px');
    }
  });
}

for (const width of [320,390]) for (const kind of ['points','fixed-ticket','receipt']) {
  test('AC-ADMIN-OTHER-DATE-'+kind.toUpperCase()+'-'+width+' — native date stays inside its field',async({page:p},info)=>{
    const realBrowser=typeof p.setViewportSize==='function';
    if(realBrowser) await p.setViewportSize({width,height:820});
    if(kind==='points'){
      await openCard(p);
      await select(p,'cardExpiryMode','date');
    }else if(kind==='fixed-ticket'){
      await openEvent(p,'fixed');
      await select(p,'fixedTicketExpiryMode','fixed_date');
    }else await seedAccessible(p,info.fixture);
    const field=p.locator('#'+({points:'cardExpiresOn','fixed-ticket':'fixedTicketExpiryDate',receipt:'accessibleAdminDate'})[kind]);
    await expect(field).toBeVisible();
    await expect(field).toHaveAttribute('type','date');
    for(const value of ['',today()]){
      await field.fill(value);
      await expect(field).toHaveValue(value);
      if(!realBrowser) continue;
      await expect(field).toHaveCSS('padding-left','0px');
      await expect(field).toHaveCSS('padding-right','0px');
      const edges=await field.evaluate(input=>{
        const box=input.getBoundingClientRect(), parent=input.parentElement.getBoundingClientRect();
        return {left:box.left-parent.left,right:parent.right-box.right};
      });
      expect(edges.left).toBeGreaterThanOrEqual(-1);
      expect(edges.right).toBeGreaterThanOrEqual(-1);
    }
  });
}

test('AC-ADMIN-REGISTER-008 — mobile date updates load one quote without selecting a time',async({page:p},info)=>{
  if (!p.mouse?.wheel) return;
  await p.setViewportSize({width:320,height:720});
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  const dateInput=form.locator('[data-phone-date]');
  await form.locator('.service-category-trigger').click();
  await form.locator('button[aria-label="增加 QA service"]').click();
  await expect(form.locator('[data-phone-slot-grid] button:not(:disabled)').first()).toBeEnabled();
  const nextDate=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  await dateInput.fill(nextDate);
  const latest=form.locator('[data-phone-slot-grid] button:not(:disabled)').first();
  await expect(latest).toBeEnabled();
  const matching=()=>calls(info.fixture,'admin.booking.phone.slots').filter(c=>c.payload.bookingDate===nextDate);
  await expect.poll(()=>matching().length).toBeGreaterThan(0);
  expect(matching()).toHaveLength(1);
  await expect(form.locator('[data-phone-slot-grid] button[aria-pressed="true"]')).toHaveCount(0);
  await expect(form.locator('button[type="submit"]')).toBeDisabled();
  // Model an orphaned compatibility click after the date picker closes.
  // This is not a claim that Chromium reproduces the iOS native picker.
  await latest.evaluate(button=>button.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1})));
  await expect(latest).toHaveAttribute('aria-pressed','false');
  await dateInput.scrollIntoViewIfNeeded();
  const layout=await dateInput.evaluate(input=>{
    const a=input.getBoundingClientRect();
    const label=input.closest('label').getBoundingClientRect();
    const slots=input.form.querySelector('[data-phone-slot-grid]').getBoundingClientRect();
    const control=document.elementFromPoint(a.right-12,a.top+a.height/2);
    return {within:a.left>=label.left&&a.right<=label.right+1,separate:slots.top>a.bottom,hit:control===input};
  });
  expect(layout).toEqual({within:true,separate:true,hit:true});
  const cdp=await p.context().newCDPSession(p);
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    await latest.scrollIntoViewIfNeeded();
    const box=await latest.boundingBox();
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(latest).toHaveAttribute('aria-pressed','true');
  } finally { await cdp.detach(); }
  const keyboardSlot=form.locator('[data-phone-slot-grid] button:not(:disabled)').nth(1);
  await keyboardSlot.press('Enter');
  await expect(keyboardSlot).toHaveAttribute('aria-pressed','true');
  await expect(latest).toHaveAttribute('aria-pressed','false');
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

test('BOOKING_PHONE_CONFLICT — occupied slot is grey and disabled; cancel then rebook',async({page:p},info)=>{
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  info.fixture.bookings.push({
    bookingId:'online-occupied',bookingDate:date,startTime:'10:00',endTime:'10:40',status:'confirmed',
    memberId:'member-1',memberCode:'TEST1',memberDisplayName:'Existing member',totalDurationMinutes:40,
    items:[{serviceId:'service-1',serviceTitle:'QA service',quantity:1,unitDurationMinutes:30,unitPriceAmount:100}],
    updatedAt:version,benefits:[],
  });
  await booking(p,'bookingAdminQueueSubtab');
  await expect(p.locator('#bookingAdminPhoneCreateButton')).toHaveText('登記預約');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await expect(form).toBeVisible();
  await expect(p.locator('#bookingAdminCrudModalTitle')).toHaveText('登記預約');
  await expect(form.locator('[data-phone-number]')).toHaveCount(0);
  await form.locator('[data-phone-date]').fill(date);
  await form.locator('button[aria-label="增加 QA service"]').click();
  await expect(form.locator('[data-phone-duration]')).toContainText('總服務時間：40 分鐘（項目 30 分鐘＋店內服務 10 分鐘');
  const group = form.locator('.service-picker-fieldset .booking-phone-service-group').filter({ hasText: 'Body' });
  const expectedColor = await p.evaluate(() => String(window.BookingServiceTypeColor.slot('Body')));
  await expect(group).toHaveAttribute('data-service-type-color', expectedColor);
  await expect(form.locator('.selected-service-fieldset .booking-phone-service-group')).toHaveAttribute('data-service-type-color', expectedColor);
  const previewCount = calls(info.fixture,'admin.booking.phone.slots').length;
  await form.locator('button[aria-label="增加 QA second service"]').click();
  await expect(form.locator('[data-phone-service-message]')).toContainText('相同類型「Body」');
  await expect(form.locator('button[aria-label="增加 QA service"]')).toBeHidden();
  await expect(form.locator('.booking-phone-selected-item')).toHaveCount(1);
  expect(calls(info.fixture,'admin.booking.phone.slots')).toHaveLength(previewCount);
  const removal = form.locator('button[aria-label="移除 QA service"]');
  // Chromium drives a native keypress; JSDOM exercises the resulting activation and focus handler.
  const activate = control => typeof control.press === 'function' ? control.press('Enter')
    : control.evaluate(button => { button.focus(); button.click(); });
  const focused = control => control.evaluate(button => button === button.ownerDocument.activeElement);
  await activate(removal);
  await expect(form.locator('.booking-phone-selected-item')).toHaveCount(0);
  const originalAdd = group.locator('button[aria-label="增加 QA service"]');
  await expect(originalAdd).toBeVisible();
  await expect.poll(() => focused(originalAdd)).toBe(true);
  expect(await group.evaluate(el => Array.from(el.querySelectorAll('.booking-phone-service-option button'))
    .filter(button => button.getClientRects().length).map(button => button.getAttribute('aria-label')).join('|')
  )).toBe('增加 QA service|增加 QA second service');
  await activate(originalAdd);
  await expect.poll(() => focused(removal)).toBe(true);
  await expect(originalAdd).toBeHidden();
  await expect(form.locator('[data-phone-duration]')).toContainText('總服務時間：40 分鐘');
  const occupied=form.locator('.booking-phone-slot').filter({hasText:'10:00'});
  const overlapping=form.locator('.booking-phone-slot').filter({hasText:'10:30'});
  await expect(occupied).toBeDisabled();
  await expect(occupied).toHaveAttribute('data-unavailable-reason','occupied');
  await expect(overlapping).toBeDisabled();
  await expect(form.getByRole('button',{name:'確認登記'})).toBeDisabled();
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
  const rejected={
    requestId:'PHONE-00000000-0000-4000-8000-000000000001',
    bookingDate:date,startTime:'10:00',contactSurname:'陳',contactSalutation:'ms',
    items:[{serviceId:'service-1',quantity:1}],adminNote:'',
  };
  let conflictError = null;
  try { transport(info.fixture,'admin.booking.phone.create',rejected,'booking-api',false); }
  catch (error) { conflictError = error; }
  expect(conflictError?.code).toBe('PHONE_BOOKING_CONFLICT');
  expect(/請先取消原預約/.test(String(conflictError?.message))).toBe(true);
  expect(info.fixture.bookings).toHaveLength(1);
  await form.locator('button[data-cancel]').click();
  await p.locator('[data-booking-filter="confirmed"]').click();
  const original=await expandGeneralBooking(p,'online-occupied');
  await original.getByRole('button',{name:'取消預約'}).click();
  await expect.poll(()=>info.fixture.bookings[0]?.status).toBe('cancelled');
  await click(p,'bookingAdminPhoneCreateButton');
  const next=p.locator('[data-phone-booking-form]');
  await next.locator('[data-phone-date]').fill(date);
  await next.locator('button[aria-label="增加 QA service"]').click();
  const freed=next.locator('.booking-phone-slot').filter({hasText:'10:00'});
  await expect(freed).toBeEnabled();
  await freed.click();
  await expect(next.getByRole('button',{name:'確認登記'})).toBeEnabled();
  await next.locator('[data-phone-surname]').fill('陳');
  await next.locator('[data-phone-salutation]').selectOption('ms');
  await next.locator('[data-phone-note]').fill('櫃檯登記');
  await next.getByRole('button',{name:'確認登記'}).click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const createdCalls=calls(info.fixture,'admin.booking.phone.create');
  expect(createdCalls).toHaveLength(1);
  const payload=createdCalls[0].payload;
  expect(payload).toMatchObject({bookingDate:date,startTime:'10:00',contactSurname:'陳',items:[{serviceId:'service-1',quantity:1}]});
  expect(Object.prototype.hasOwnProperty.call(payload,'contactPhone')).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(payload,'allowOverlap')).toBe(false);
  expect(info.fixture.bookings.filter(b=>b.status==='confirmed'&&b.startTime==='10:00')).toHaveLength(1);
  const phoneId=info.fixture.bookings.find(b=>b.bookingSource==='phone')?.bookingId;
  expect(phoneId).toMatch(/^phone-/);
  const phone=await expandGeneralBooking(p,phoneId);
  await expect(phone).toContainText('管理端登記 · 現場安排');
  await expect(phone.getByRole('button',{name:'確認服務完成'})).toHaveCount(0);
  await expect(phone.getByRole('button',{name:'修改預約票券'})).toHaveCount(0);
  await expect(phone.getByRole('button',{name:'取消登記預約'})).toHaveCount(1);
  transport(info.fixture,'admin.booking.phone.create',payload);
  expect(info.fixture.bookings.filter(b=>b.bookingSource==='phone')).toHaveLength(1);
  const reread=transport(info.fixture,'admin.booking.phone.slots',{bookingDate:date,items:[{serviceId:'service-1',quantity:1}]},'booking-api',false);
  expect(reread.slots.find(slot=>slot.startTime==='10:00')).toMatchObject({available:false,unavailableReason:'occupied'});
});

test('BOOKING_PHONE_SERVICE_DURATION — member-style multi-service, exact store minutes and unavailable slots',async({page:p},info)=>{
  info.fixture.settings.storeServiceMinutes=25;
  info.fixture.services[1].serviceType='Foot';
  info.fixture.services.push({serviceId:'service-3',title:'QA addon',serviceType:'Addons',durationMinutes:15,priceAmount:50,isActive:true,requiresCompanionService:true});
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await form.locator('[data-phone-date]').fill(date);
  await expect(form.locator('.booking-phone-service-group')).toHaveCount(3);
  await form.locator('button[aria-label="增加 QA addon"]').click();
  await expect(form.locator('[data-phone-service-message]')).toContainText('先選擇一般預約項目');
  await form.locator('button[aria-label="增加 QA service"]').click();
  await form.locator('button[aria-label="增加 QA second service"]').click();
  await form.locator('button[aria-label="增加 QA addon"]').click();
  await expect(form.locator('[data-phone-selected-list]')).toContainText('QA service');
  await expect(form.locator('[data-phone-duration]')).toContainText('總服務時間：100 分鐘（項目 75 分鐘＋店內服務 25 分鐘');
  const requestCalls=calls(info.fixture,'admin.booking.phone.slots');
  expect(requestCalls.at(-1).payload.items).toEqual([
    {serviceId:'service-1',quantity:1},{serviceId:'service-2',quantity:1},{serviceId:'service-3',quantity:1},
  ]);
  const first=form.locator('.booking-phone-slot').filter({hasText:'10:00'});
  await expect(first).toBeEnabled();
  await first.click();
  await form.locator('[data-phone-surname]').fill('林');
  await form.getByRole('button',{name:'確認登記'}).click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const created=info.fixture.bookings.find(b=>b.bookingSource==='phone');
  expect(created.totalDurationMinutes).toBe(100);
  expect(created.items).toHaveLength(3);
  expect(created.items[0].quantity).toBe(1);
  await p.locator('[data-booking-filter="confirmed"]').click();
  const visible=p.locator('#bookingAdminQueue [data-booking-id="'+created.bookingId+'"]');
  await expect(visible).toContainText('總服務時間');
  await expect(visible).toContainText('100 分鐘');
  const repeat=transport(info.fixture,'admin.booking.phone.slots',{bookingDate:date,items:[{serviceId:'service-1',quantity:1}]},'booking-api',false);
  expect(repeat.slots.find(slot=>slot.startTime==='10:00')).toMatchObject({available:false,unavailableReason:'occupied'});
});

test('BOOKING_TYPE — create, edit reward rule, reread and delete type',async({page:p},info)=>{
  await booking(p);await click(p,'bookingAdminNewTypeButton');await p.locator('[data-type-name]').fill('QA type');await expect(p.locator('[data-type-female-tech-required]')).toHaveCount(0);await p.locator('[data-type-reward-enabled]').check();await p.locator('[data-type-reward-minutes]').fill('30');await p.locator('[data-type-reward-card]').selectOption('card-1');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const orderRow=p.locator('#bookingAdminTypeList .booking-admin-service-row').filter({hasText:'QA type'});
  const saveSort=p.locator('#bookingAdminSaveTypeOrderButton');
  const discardSort=p.locator('#bookingAdminDiscardTypeOrderButton');
  await orderRow.getByRole('button',{name:'上移'}).click();
  await expect(p.locator('#bookingAdminTypeList .booking-admin-service-row').first()).toContainText('QA type');
  await expect(saveSort).toBeEnabled();
  await expect(p.locator('#bookingAdminTypeOrderStatus')).toContainText('未儲存');
  expect(info.fixture.serviceTypes[0].name).toBe('Body');
  expect(calls(info.fixture,'admin.booking.type.reorder')).toHaveLength(0);
  await orderRow.getByRole('button',{name:'下移'}).click();
  await expect(p.locator('#bookingAdminTypeList .booking-admin-service-row').first()).toContainText('Body');
  await expect(saveSort).toBeDisabled();
  expect(calls(info.fixture,'admin.booking.type.reorder')).toHaveLength(0);
  await orderRow.getByRole('button',{name:'上移'}).click();
  await saveSort.click();
  await expect.poll(()=>info.fixture.serviceTypes[0].name).toBe('QA type');
  expect(calls(info.fixture,'admin.booking.type.reorder')).toHaveLength(1);
  await expect(saveSort).toBeDisabled();
  // The button is also disabled while the confirmed write is refreshing its
  // catalog. Wait for visible completion before starting another draft move.
  await expect(p.locator('#bookingAdminTypeMessage')).toContainText('排序已儲存');
  await orderRow.getByRole('button',{name:'下移'}).click();
  expect(info.fixture.serviceTypes[0].name).toBe('QA type');
  await expect(discardSort).toBeEnabled();
  await discardSort.click();
  await expect(p.locator('#bookingAdminTypeList .booking-admin-service-row').first()).toContainText('QA type');
  expect(calls(info.fixture,'admin.booking.type.reorder')).toHaveLength(1);
  const row=p.locator('#bookingAdminTypeList .booking-admin-service-row').filter({hasText:'QA type'});await row.getByRole('button',{name:'修改'}).click();await p.locator('[data-type-name]').fill('QA type edited');await p.locator('[data-type-reward-minutes]').fill('60');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();expect(info.fixture.serviceTypes.find(t=>t.name==='QA type edited')).toMatchObject({rewardMinutesPerPoint:60,rewardPointCardId:'card-1'});await p.locator('#bookingAdminTypeList .booking-admin-service-row').filter({hasText:'QA type edited'}).getByRole('button',{name:'刪除'}).click();await expect.poll(()=>info.fixture.serviceTypes.length).toBe(1);
});
async function fillService(row,title){await row.locator('[data-field="title"]').fill(title);await row.locator('[data-field="serviceType"]').selectOption('Body');await row.locator('[data-field="durationMinutes"]').fill('45');await row.locator('[data-field="priceAmount"]').fill('350');await row.locator('[data-field="requiresCompanionService"]').check();}

test('BOOKING_SERVICE — create, edit, add-on rule, price, always-open status and delete',async({page:p},info)=>{
  await booking(p);await click(p,'bookingAdminNewServiceButton');await fillService(p.locator('#bookingAdminCrudModal'),'QA created service');await p.locator('#bookingAdminCrudModal [data-field="femaleRequiresFemaleTechnician"]').check();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const itemRule=info.fixture.services.find(item=>item.title==='QA created service');
  expect(itemRule.femaleRequiresFemaleTechnician).toBe(true);
  expect(info.fixture.services.find(item=>item.serviceId==='service-1').femaleRequiresFemaleTechnician===true).toBe(false);
  const techRow=p.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA primary'});
  const choices=p.locator('#bookingAdminTechnicianServices');
  const savedService=info.fixture.services.find(s=>s.title==='QA created service');
  const resourceReads=calls(info.fixture,'admin.booking.resources.bootstrap').length;
  await click(p,'bookingAdminTechniciansSubtab');
  await techRow.locator('[data-booking-admin-action="edit-technician"]').click();
  const syncedChoice=choices.locator(`input[type="checkbox"][value="${savedService.serviceId}"]`);
  await expect(choices.locator(`label:has(input[value="${savedService.serviceId}"])`)).toContainText('QA created service');
  await expect(syncedChoice).toBeVisible();
  await expect(syncedChoice).not.toBeChecked();
  await syncedChoice.check();
  await p.locator('#bookingAdminTechnicianGender').selectOption('male');
  await click(p,'bookingAdminSaveTechnicianButton');
  await expect(p.locator('#bookingAdminTechnicianModal')).toBeHidden();
  expect(info.fixture.technicians.find(t=>t.name==='QA primary').allowedServiceIds).toContain(savedService.serviceId);
  expect(calls(info.fixture,'admin.booking.resources.bootstrap')).toHaveLength(resourceReads);

  await click(p,'bookingAdminServicesSubtab');
  const row=p.locator('#bookingAdminServiceList .booking-admin-service-row').filter({hasText:'QA created service'});
  await row.getByRole('button',{name:'修改'}).click();
  await p.locator('[data-field="priceAmount"]').fill('500');
  await p.locator('#bookingAdminCrudModal button[type="submit"]').click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(info.fixture.services.find(s=>s.title==='QA created service')).toMatchObject({priceAmount:500,requiresCompanionService:true,isActive:true});
  await row.getByRole('button',{name:'刪除'}).click();
  await expect(row).toHaveCount(0);
  await expect.poll(()=>info.fixture.services.length).toBe(2);
  await click(p,'bookingAdminTechniciansSubtab');
  await techRow.locator('[data-booking-admin-action="edit-technician"]').click();
  await expect(syncedChoice).toHaveCount(0);
  await click(p,'bookingAdminTechnicianModalCancel');
});
test('BOOKING_SERVICE_BATCH — add/remove rows, persist batch, select, edit and delete',async({page:p},info)=>{
  await booking(p);await click(p,'bookingAdminBatchAddButton');await p.locator('[data-add-row]').click();await p.locator('[data-batch-row]').nth(2).getByRole('button',{name:'移除此列'}).click();await expect(p.locator('[data-batch-row]')).toHaveCount(2);
  for(let i=0;i<2;i++)await fillService(p.locator('[data-batch-row]').nth(i),'QA batch service '+i);await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  const selected=p.locator('#bookingAdminServiceList .booking-admin-service-row').filter({hasText:'QA batch service'});for(let i=0;i<2;i++)await selected.nth(i).locator('input[type="checkbox"]').check();await click(p,'bookingAdminBatchEditButton');await p.locator('[data-batch-row] [data-field="priceAmount"]').first().fill('450');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();for(let i=0;i<2;i++)await selected.nth(i).locator('input[type="checkbox"]').check();await click(p,'bookingAdminBatchDeleteButton');await expect.poll(()=>info.fixture.services.length).toBe(2);expect(calls(info.fixture,'admin.booking.services.batch')).toHaveLength(3);
});
test('BOOKING_TECHNICIAN — create, edit, disable, restore and primary protection',async({page:p},info)=>{
  const realBrowser=typeof p.setViewportSize === 'function';
  if (realBrowser) info.fixture.services.push(...Array.from({length:30},(_,i)=>({
    ...info.fixture.services[0],serviceId:'long-service-'+i,title:'長清單服務 '+i,
  })));
  const total=realBrowser?32:2;
  const services=p.locator('#bookingAdminTechnicianServices');
  await booking(p,'bookingAdminTechniciansSubtab');await expect(p.locator('.booking-admin-technician-row').filter({hasText:'QA primary'}).locator('[data-booking-admin-action="disable-technician"]')).toBeDisabled();await click(p,'bookingAdminNewTechnicianButton');
  await expect(p.locator('#bookingAdminTechnicianIdentityHeading')).toHaveText('基本資料');
  await expect(p.locator('#bookingAdminTechnicianServicesCount')).toContainText(`共 ${total} 項`);
  await p.locator('[data-technician-select="all"]').click();
  await expect(p.locator('#bookingAdminTechnicianServicesCount')).toContainText(`已選 ${total} / 共 ${total} 項`);
  await p.locator('[data-technician-select="none"]').click();
  await expect(p.locator('#bookingAdminTechnicianServicesCount')).toContainText(`已選 0 / 共 ${total} 項`);
  // Only real Chromium offers viewport and pixel geometry; the shared DOM
  // integration journey still asserts every control and persistence result.
  if (realBrowser) {
    for (const width of [390, 1280]) {
      await p.setViewportSize({width,height:850});
      const modal=await p.locator('#bookingAdminTechnicianModal .booking-admin-technician-modal-card').boundingBox();
      expect(modal.x).toBeGreaterThanOrEqual(-1);
      expect(modal.x + modal.width).toBeLessThanOrEqual(width+1);
      await expect(p.locator('#bookingAdminSaveTechnicianButton')).toBeVisible();
      await expect(p.locator('#bookingAdminTechnicianGender')).toBeVisible();
      // Width 1280 uses the normal modal; 390 uses the existing native page.
      // In either case the service area must show its full content without a second scrollbar.
      await expect(services.locator('input[type=checkbox]')).toHaveCount(total);
      expect(await services.evaluate(el=>({
        growth:el.scrollHeight-el.clientHeight,overflow:getComputedStyle(el).overflowY,
      }))).toEqual({growth:0,overflow:'visible'});
      await services.locator('input[value="long-service-29"]').check();
      await expect(services.locator('input[value="long-service-29"]')).toBeChecked();
      await services.locator('input[value="long-service-29"]').uncheck();
    }
  }
  await fill(p,'bookingAdminTechnicianName','QA added technician');await expect(p.locator('#bookingAdminTechnicianSortOrder')).toHaveCount(0);await p.locator('#bookingAdminTechnicianGender').selectOption('female');await p.locator('#bookingAdminTechnicianServices input[value="service-1"]').check();await click(p,'bookingAdminSaveTechnicianButton');await expect(p.locator('#bookingAdminTechnicianModal')).toBeHidden();
  expect(info.fixture.technicians.find(t=>t.name==='QA added technician')).toMatchObject({gender:'female',sortOrder:2,allowedServiceIds:['service-1']});const row=p.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA added technician'});await row.locator('[data-booking-admin-action="edit-technician"]').click();
  if (realBrowser) expect(await services.evaluate(el=>el.scrollHeight>el.clientHeight && getComputedStyle(el).overflowY==='auto')).toBe(true);
  await fill(p,'bookingAdminTechnicianName','QA edited technician');await click(p,'bookingAdminSaveTechnicianButton');await expect(p.locator('#bookingAdminTechnicianModal')).toBeHidden();
  await p.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA edited technician'}).getByRole('button',{name:'停用'}).click();await click(p,'bookingAdminTechnicianDisabledTab');await p.locator('#bookingAdminTechnicianList').getByRole('button',{name:'恢復公開'}).click();await click(p,'bookingAdminTechnicianActiveTab');await expect(p.locator('#bookingAdminTechnicianList')).toContainText('QA edited technician');expect(info.fixture.technicians.find(t=>t.name==='QA edited technician')?.isActive).toBe(true);
});
test('BOOKING_RESOURCE_SETTINGS — primary technician and party size save and reload',async({page:p},info)=>{
  await booking(p,'bookingAdminTechniciansSubtab');
  const refresh=p.locator('#bookingAdminResourceRefreshButton'),primary=p.locator('#bookingAdminPrimaryTechnician');
  const hint=p.locator('#bookingAdminPrimaryRequirementHint');
  await expect(refresh).toBeEnabled();
  await expect(p.locator('#bookingAdminRequirePrimaryTechnician')).toHaveCount(0);
  await fill(p,'bookingAdminMaxPartySize','3');await select(p,'bookingAdminPrimaryTechnician','tech-2');
  await expect(hint).toContainText('至少一位');
  await click(p,'bookingAdminSavePartySizeButton');
  await expect.poll(()=>info.fixture.settings.primaryTechnicianId).toBe('tech-2');
  await expect.poll(()=>info.fixture.settings.requirePrimaryTechnician).toBe(true);
  await click(p,'bookingAdminResourceRefreshButton');await expect(refresh).toBeEnabled();
  await expect(primary).toHaveValue('tech-2');await expect(p.locator('#bookingAdminMaxPartySize')).toHaveValue('3');
  await select(p,'bookingAdminPrimaryTechnician','');
  await expect(hint).toContainText('不必預約活動專屬技師');
  let releaseSettings;info.fixture.hold={action:'admin.booking.resources.settings.save',wait:new Promise(resolve=>{releaseSettings=resolve;})};
  await click(p,'bookingAdminSavePartySizeButton');
  try{await expect(refresh).toBeDisabled();}finally{releaseSettings();}
  await expect(refresh).toBeEnabled();await expect.poll(()=>info.fixture.settings.primaryTechnicianId).toBe('');
  await expect.poll(()=>info.fixture.settings.requirePrimaryTechnician).toBe(false);
  await click(p,'bookingAdminResourceRefreshButton');await expect(refresh).toBeEnabled();
  await expect(primary).toHaveValue('');await expect(hint).toContainText('不必預約活動專屬技師');
  await select(p,'bookingAdminPrimaryTechnician','tech-1');await click(p,'bookingAdminSavePartySizeButton');
  await expect.poll(()=>info.fixture.settings.requirePrimaryTechnician).toBe(true);
});

test('FIXED_NOTIFICATION_TIME — Taipei time, off switch and persisted reload',async({page:p},info)=>{
  await openEvent(p,'fixed');await fill(p,'fixedTicketNotifyTime','09:30');await p.locator('#fixedTicketNotifyLine').uncheck();await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.templates.length).toBe(1);expect(info.fixture.templates[0]).toMatchObject({notifyTime:'09:30',notifyLine:false});
  await p.locator('#eventTicketEditorModal .editor-modal-close').click();await expect(p.locator('#eventTicketEditorModal')).toBeHidden();
  await p.locator('#eventTicketListItems [data-fixed-ticket-id]').first().click();
  await expect(p.locator('#fixedTicketNotifyTime')).toHaveValue('09:30');await expect(p.locator('#fixedTicketNotifyLine')).not.toBeChecked();
  await fill(p,'fixedTicketNotifyTime','00:00');await p.locator('#fixedTicketNotifyLine').check();await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.templates[0].notifyTime).toBe('00:00');expect(info.fixture.templates[0].notifyLine).toBe(true);
});
test('TICKET_BOOKING_POLICY_ENTRY — point and event views explain service-specific booking requirement',async({page:p})=>{
  await click(p,'cardsTab');await click(p,'ticketSettingsTab');
  await expect(p.locator('#ticketSettingsPanel .ticket-policy-entry')).toContainText('指定適用服務項目');
  await click(p,'eventsTab');
  await expect(p.locator('#eventsPanel .ticket-policy-entry')).toContainText('指定適用服務項目');
  await booking(p,'bookingAdminSettingsSubtab');
  await expect(p.locator('#bookingAdminTicketBookingRequired')).toHaveCount(0);
  await expect(p.locator('#bookingAdminSnapshotLocationRequired')).toBeVisible();
});
test('BOOKING_SHARED_SETTINGS — overnight hours, advance window, common time without global reminder',async({page:p},info)=>{
  Object.assign(info.fixture.settings,{slotBufferMinutes:10,maxEndOverrunMinutes:30,frontdeskCopySettingAvailable:true,appendFrontdeskCopyLink:true});
  await booking(p,'bookingAdminSettingsSubtab');await fill(p,'bookingAdminStartTime','20:00');await fill(p,'bookingAdminEndTime','02:00');await fill(p,'bookingAdminSlotInterval','15');
  await expect(p.locator('#bookingAdminSlotBufferMinutes,#bookingAdminMaxEndOverrunMinutes')).toHaveCount(0);
  await fill(p,'bookingAdminAdvanceDays','1');await fill(p,'bookingAdminMaxAdvanceDays','30');await fill(p,'bookingAdminMaxAdvanceMonths','1');await fill(p,'bookingAdminPhoneNumber','06-1234567');await fill(p,'bookingAdminStoreServiceMinutes','15');
  await expect(p.locator('#bookingAdminAllowMemberBookingEdit')).toBeChecked();
  await expect(p.locator('#bookingAdminReceiptReviewEnabled')).toBeChecked();
  await p.locator('#bookingAdminAllowMemberBookingEdit').uncheck();
  await expect(p.locator('#bookingAdminAppendFrontdeskCopyLink')).toBeChecked();
  await p.locator('#bookingAdminAppendFrontdeskCopyLink').uncheck();
  await p.locator('#bookingAdminSnapshotLocationRequired').check();
  await p.evaluate(() => window.TicketLocationEditors.snapshot.set([{name:'QA 指定門市',latitude:25.033964,longitude:121.564468,radiusMeters:100}]));
  await expect(p.locator('#bookingAdminReminderEnabled, #bookingAdminReminderTime')).toHaveCount(0);await click(p,'bookingAdminSaveSettingsButton');
  await expect.poll(()=>calls(info.fixture,'admin.booking.settings.save').length).toBe(1);await expect(p.locator('#bookingAdminSettingsMessage')).toContainText('儲存');
  expect(info.fixture.settings).toMatchObject({workEndTime:'02:00',maxAdvanceMonths:1,phoneBookingNumber:'06-1234567',snapshotLocationRequired:true,slotBufferMinutes:10,maxEndOverrunMinutes:30,appendFrontdeskCopyLink:false});
  await p.reload();await booking(p,'bookingAdminSettingsSubtab');await expect(p.locator('#bookingAdminPhoneNumber')).toHaveValue('06-1234567');await expect(p.locator('#bookingAdminMaxAdvanceMonths')).toHaveValue('1');
  await expect(p.locator('#bookingAdminAllowMemberBookingEdit')).not.toBeChecked();
  await expect(p.locator('#bookingAdminReceiptReviewEnabled')).toBeChecked();
  expect(Object.hasOwn(calls(info.fixture,'admin.booking.settings.save')[0].payload,'bookingReceiptReviewEnabled')).toBe(false);
  await p.locator('#bookingAdminReceiptReviewEnabled').uncheck();
  await expect(p.locator('#bookingAdminAppendFrontdeskCopyLink')).not.toBeChecked();
  await expect(p.locator('#bookingAdminSnapshotLocationRequired')).toBeChecked();await p.locator('#bookingAdminSnapshotLocationRequired').uncheck();
  await click(p,'bookingAdminSaveSettingsButton');await expect.poll(()=>info.fixture.settings.snapshotLocationRequired).toBe(false);
  for(const call of calls(info.fixture,'admin.booking.settings.save')){
    expect(Object.hasOwn(call.payload, 'slotBufferMinutes')).toBe(false);
    expect(Object.hasOwn(call.payload, 'maxEndOverrunMinutes')).toBe(false);
  }
  expect(info.fixture.settings).toMatchObject({slotBufferMinutes:10,maxEndOverrunMinutes:30});
  info.fixture.settings.frontdeskCopySettingAvailable=false;
  await p.reload();await booking(p,'bookingAdminSettingsSubtab');
  await expect(p.locator('#bookingAdminAllowMemberBookingEdit')).not.toBeChecked();
  await expect(p.locator('#bookingAdminReceiptReviewEnabled')).not.toBeChecked();
  await p.locator('#bookingAdminReceiptReviewEnabled').check();
  await p.locator('#bookingAdminAllowMemberBookingEdit').check();
  await expect(p.locator('#bookingAdminAppendFrontdeskCopyLink')).toBeHidden();
  await fill(p,'bookingAdminAdvanceDays','2');await click(p,'bookingAdminSaveSettingsButton');
  await expect.poll(()=>calls(info.fixture,'admin.booking.settings.save').length).toBe(3);
  expect(Object.hasOwn(calls(info.fixture,'admin.booking.settings.save').at(-1).payload,'appendFrontdeskCopyLink')).toBe(false);
  expect(info.fixture.settings).toMatchObject({allowMemberBookingEdit:true,bookingReceiptReviewEnabled:true});

});
test('BOOKING_MESSAGES_SETTINGS — one save, reload, invalid input and conflicting drafts',async({page:p},info)=>{
  await booking(p,'bookingAdminMessagesSubtab');
  const form=p.locator('#bookingAdminMessagesForm'),save=p.locator('#bookingAdminMessagesSave');
  await expect(form.locator('button[type="submit"]')).toHaveCount(1);
  await expect(save).toBeDisabled();
  await expect(p.locator('#bookingAdminMessagesAudienceHeading')).toHaveText('會員端顯示訊息');
  await expect(p.locator('#bookingAdminMessagesLineHeading')).toHaveText('LINE 預約通知');
  await expect(p.locator('.booking-admin-messages-help')).toContainText('不會因儲存設定立即群發');
  await fill(p,'bookingAdminNotice','QA line 1\\nQA line 2');
  const typedNotice=await p.locator('#bookingAdminNotice').inputValue();
  await expect(p.locator('#bookingAdminNoticeCount')).toHaveText(typedNotice.length.toLocaleString('zh-TW')+' / 2,000 字');
  await fill(p,'bookingAdminPendingMessage','我們已收到預約申請\n請等待工作人員確認');
  const pendingPreview=p.locator('#bookingAdminPendingMessagePreview');
  await expect(pendingPreview.locator('.booking-admin-message-preview-line')).toHaveCount(9);
  await expect(pendingPreview.locator('.booking-admin-message-preview-line').nth(0)).toHaveText('【預約申請】');
  await expect(pendingPreview.locator('.booking-admin-message-preview-line').nth(7)).toHaveText('提醒事項：我們已收到預約申請');
  await expect(pendingPreview.locator('.booking-admin-message-preview-line').nth(8)).toHaveText('請等待工作人員確認');
  await expect(pendingPreview).not.toContainText('\\');
  await fill(p,'bookingAdminPendingMessage','預約已送出，請等待管理員確認。');
  await expect(p.locator('#bookingAdminRejectionMessage')).toHaveCount(0);
  await fill(p,'bookingAdminReminderMessage','請準時抵達\n提醒保留時間');
  const reminderPreview=p.locator('#bookingAdminReminderMessagePreview');
  await expect(reminderPreview.locator('.booking-admin-message-preview-line').nth(0)).toHaveText('【預約提醒】');
  await expect(reminderPreview.locator('.booking-admin-message-preview-line').nth(1)).toHaveText('提醒事項：請準時抵達');
  await expect(reminderPreview.locator('.booking-admin-message-preview-line').nth(2)).toHaveText('提醒保留時間');
  await expect(reminderPreview).not.toContainText('\\');
  await fill(p,'bookingAdminReminderMessage','您的預約即將開始，請準時到場。');
  await fill(p,'bookingAdminOnsiteEditMessage','預約超過線上修改期限，請至現場辦理。');
  await expect(save).toBeEnabled();
  await click(p,'bookingAdminMessagesSave');
  await expect.poll(()=>calls(info.fixture,'admin.booking.messages.save').length).toBe(1);
  await expect(p.locator('#bookingAdminMessagesStatus')).toContainText('四項訊息已一次儲存');
  expect(info.fixture.settings.bookingNotice).toBe('QA line 1\\nQA line 2');
  expect(info.fixture.settings.pendingMessage).toBe('預約已送出，請等待管理員確認。');
  expect(Object.hasOwn(calls(info.fixture,'admin.booking.messages.save')[0].payload,'rejectionMessage')).toBe(false);
  expect(info.fixture.settings.reminderMessage).toBe('您的預約即將開始，請準時到場。');
  expect(info.fixture.settings.onsiteEditMessage).toBe('預約超過線上修改期限，請至現場辦理。');
  expect(info.fixture.settings.holidayNotice).toBe('legacy holiday text');
  expect(info.fixture.settings.outOfRangeNotice).toBe('legacy range text');
  expect(Object.hasOwn(calls(info.fixture,'admin.booking.messages.save')[0].payload,'outOfRangeNotice')).toBe(false);
  expect(Object.hasOwn(calls(info.fixture,'admin.booking.messages.save')[0].payload,'holidayNotice')).toBe(false);
  expect(calls(info.fixture,'admin.booking.messages.save')[0].payload.onsiteEditMessage).toBe('預約超過線上修改期限，請至現場辦理。');
  await p.reload();
  await booking(p,'bookingAdminMessagesSubtab');
  await expect(p.locator('#bookingAdminNotice')).toHaveValue('QA line 1\\nQA line 2');
  await expect(p.locator('#bookingAdminOnsiteEditMessage')).toHaveValue('預約超過線上修改期限，請至現場辦理。');
  await expect(p.locator('#bookingAdminHolidayNotice')).toHaveCount(0);
  await expect(p.locator('#bookingAdminOutOfRangeNotice')).toHaveCount(0);
  await expect(p.locator('#bookingAdminPendingMessage')).toHaveValue('預約已送出，請等待管理員確認。');
  await fill(p,'bookingAdminPendingMessage',' ');
  await click(p,'bookingAdminMessagesSave');
  await expect(p.locator('#bookingAdminMessagesStatus')).toContainText('必須為 1–400 字');
  expect(calls(info.fixture,'admin.booking.messages.save')).toHaveLength(1);
  await fill(p,'bookingAdminPendingMessage','修正後等待確認。');
  const beforeConflict=info.fixture.settings.pendingMessage;
  info.fixture.settings.updatedAt='2040-01-01T00:00:00.000Z';
  await click(p,'bookingAdminMessagesSave');
  await expect.poll(()=>calls(info.fixture,'admin.booking.messages.save').length).toBe(2);
  await expect(p.locator('#bookingAdminMessagesStatus')).toContainText('其他管理員已修改設定');
  await expect(p.locator('#bookingAdminPendingMessage')).toHaveValue('修正後等待確認。');
  expect(info.fixture.settings.pendingMessage).toBe(beforeConflict);
  // The shared DOM harness has no viewport/geometry API. Actual Chromium
  // exercises the 390px layout; the CSS breakpoint is also contract-tested.
  if (typeof p.setViewportSize === 'function') {
    await p.setViewportSize({width:390,height:844});
    const noticeCard=await p.locator('#bookingAdminNotice').boundingBox();
    const onsiteCard=await p.locator('#bookingAdminOnsiteEditMessage').boundingBox();
    expect(noticeCard && onsiteCard).toBeTruthy();
    expect(onsiteCard.y).toBeGreaterThan(noticeCard.y+noticeCard.height);
    expect(onsiteCard.x).toBeGreaterThanOrEqual(0);
    expect(onsiteCard.x+onsiteCard.width).toBeLessThanOrEqual(390);
  }
});

async function expandGeneralBooking(p, bookingId='booking-1'){
  const disclosure=p.locator('#bookingAdminQueue > details[data-booking-id="'+bookingId+'"]');
  await expect(disclosure).toBeVisible();
  if(await disclosure.getAttribute('open')===null)await disclosure.locator(':scope > summary').click();
  await expect(disclosure).toHaveAttribute('open','');
  return disclosure;
}

function seedBooking(s,status='pending'){
  s.bookings=[{bookingId:'booking-1',memberId:'member-1',memberDisplayName:'QA booking member',contactSurname:'QA',contactSalutation:'mr',contactPhone:'+886912345678',memberCode:'TEST1',bookingDate:today(),startTime:'10:00',endTime:'10:30',status,totalDurationMinutes:30,updatedAt:version,createdAt:version,items:[{serviceId:'service-1',serviceTitle:'QA service',quantity:1,unitDurationMinutes:30,subtotalMinutes:30,serviceType:'Body'}],benefits:[]}];
}
test('BOOKING_LINE_COPY_LINK — authorized LIFF fallback opens only its booking, and copy waits for a click',async({page:p},info)=>{
  if(typeof p.addInitScript !== 'function') return; // Real Chromium tests user-gesture clipboard.
  const id='30000000-0000-4000-8000-000000000001';
  seedBooking(info.fixture);
  const b=info.fixture.bookings[0];
  b.bookingId=id;
  b.firstParticipantGender='male';
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.lastCopied=text;}}});
  });
  let requestedStore, reads = 0, entranceGate;
  await p.route('https://fixture.supabase.co/functions/v1/frontdesk-api',async route=>{
    const payload = route.request().postDataJSON();
    requestedStore=payload.business;
    reads++;
    if (entranceGate) await entranceGate;
    expect(payload).toEqual({action:'frontdesk.public',business:'fixture-merchant',includeCopyRoute:true});
    return route.fulfill({json:{ok:true,data:{
      business:'fixture-merchant',frontdesk:{enabled:true,loginChannelId:'2010791619',liffId:'2010791619-fixture-desk'},
      appendFrontdeskCopyLink:true,frontdeskCopyRoute:'https://liff.line.me/2010791619-fixture-desk?business=fixture-merchant',
    }}});
  });
  const frontdesk='https://liff.line.me/2010791619-fixture-desk?business=fixture-merchant';
  const completeCopy=async button=>{
    await button.click();
    await expect.poll(async()=>Boolean(await button.getAttribute('title'))||Boolean(await p.evaluate(()=>window.lastCopied))).toBe(true);
    if(await button.getAttribute('title')){
      expect(await p.evaluate(()=>window.lastCopied)).toBeUndefined();
      await expect(button).toBeEnabled();await button.click();
    }
  };

  const target=new URL(p.url());
  target.searchParams.set('directAwardScope','1');
  target.searchParams.set('bookingId',id);
  target.searchParams.set('bookingAction','copy');
  await p.goto(target.href);
  const card=p.locator('#bookingAdminQueue > .booking-detail-target');
  await expect(card).toHaveAttribute('data-booking-id',id);
  await expect(card).toHaveAttribute('open','');
  await expect(card).toContainText('請按「複製預約內容」將完整資料複製到剪貼簿');
  expect(await p.evaluate(()=>window.lastCopied)).toBeUndefined();
  await expect.poll(()=>requestedStore).toBe('fixture-merchant');
  await completeCopy(card.locator('.booking-received-summary .booking-copy-button'));
  await expect.poll(()=>p.evaluate(()=>window.lastCopied)).toMatch(/日期：[0-9-]+\n時間：10:00\n預約人：QA先生\n電話：0912345678/);
  expect((await p.evaluate(()=>window.lastCopied)).endsWith('\n\n'+frontdesk)).toBe(true);
  expect(info.fixture.calls.some(c=>c.payload?.bookingId===id)).toBe(true);

  const readsBeforeRefresh=reads;
  let releaseEntrance;
  entranceGate = new Promise(resolve=>{releaseEntrance=resolve;});
  await p.evaluate(()=>{
    const before = Date.now;
    Date.now = () => before() + 61000;
    delete window.lastCopied;
  });
  const copy = card.locator('.booking-received-summary .booking-copy-button');
  await expect(copy).toBeEnabled();
  await copy.click();
  await expect(copy).toHaveText('正在確認櫃檯入口…');
  expect(await p.evaluate(()=>window.lastCopied)).toBeUndefined();
  await expect.poll(()=>reads).toBe(readsBeforeRefresh+1);
  entranceGate = null;
  releaseEntrance();
  await expect(copy).toHaveText('請再按一次複製');
  await expect(copy).toBeEnabled();
  await copy.click();
  await expect.poll(()=>p.evaluate(()=>window.lastCopied)).toContain(frontdesk);


  // A cancellation notice never copies automatically, and its exact header
  // is bound to the live state of the booking reached via the authenticated link.
  for(const mode of ['copy-cancelled','copy-cancel-requested']){
    const cancelled=mode==='copy-cancelled';
    Object.assign(b,{
      status:cancelled?'cancelled':'confirmed',
      cancellationRequestedAt:version,
      cancellationReviewedAt:cancelled?version:null,
      cancellationDecision:cancelled?'approved':null,
      cancelledAt:cancelled?version:null,
    });
    target.searchParams.set('bookingAction',mode);
    await p.goto(target.href);
    await expect(card).toHaveAttribute('data-booking-id',id);
    if(cancelled) await expect(card).toHaveAttribute('data-booking-copy-cancellation','true');
    else expect(await card.getAttribute('data-booking-copy-cancellation')).toBeNull();
    expect(await p.evaluate(()=>window.lastCopied)).toBeUndefined();
    await completeCopy(card.locator('.booking-received-summary .booking-copy-button'));
    await expect.poll(()=>p.evaluate(()=>window.lastCopied)).toMatch(cancelled
      ? /^------取消預約-----\n日期：[0-9-]+\n時間：10:00\n預約人：QA先生\n電話：0912345678/
      : /^日期：[0-9-]+\n時間：10:00/);
  }

  // A stale completed-cancellation link cannot label a pending booking as cancelled.
  target.searchParams.set('bookingAction','copy-cancelled');
  await p.goto(target.href);
  await expect(card).toHaveAttribute('data-booking-id',id);
  expect(await card.getAttribute('data-booking-copy-cancellation')).toBeNull();
  await completeCopy(card.locator('.booking-received-summary .booking-copy-button'));
  await expect.poll(()=>p.evaluate(()=>window.lastCopied)).toMatch(/^日期：[0-9-]+\n時間：10:00/);
});
test('BOOKING_QUEUE_COLLAPSIBLE — five summary fields, compact copy and original actions only after opening',async({page:p},info)=>{
  seedBooking(info.fixture);
  await booking(p,'bookingAdminQueueSubtab');
  const row=p.locator('#bookingAdminQueue > [data-booking-id="booking-1"]');
  const summary=row.locator('summary');
  await expect(summary).toBeVisible();
  const summaryFields=()=>summary.evaluate(node=>JSON.stringify([...node.children].filter(field=>field.matches('span,strong')).map(field=>field.textContent)));
  await expect.poll(summaryFields).toBe(JSON.stringify([
    '待確認',`日期：${today()}`,'預約時間：10:00','預約人：QA先生','電話：0912345678','預約項目：QA service',
  ]));
  const tone=summary.locator('.booking-queue-tone-label');
  await expect(tone).toHaveCount(1);
  await expect(tone).toHaveText('待確認');
  await expect(tone).toBeVisible();
  await expect(summary.locator('strong')).toHaveText('預約人：QA先生');
  await expect(summary.locator('.booking-compact-copy-button')).toBeVisible();
  await expect(row.getByRole('button',{name:'確認預約',includeHidden:true})).toBeHidden();
  // Only Chromium simulates native keyboard activation; the DOM lane clicks the same disclosure.
  if(typeof summary.press==='function')await summary.press('Enter');
  else await summary.click();
  if(typeof summary.press==='function')await expect(tone).toBeHidden();
  await expect(row.getByRole('button',{name:'確認預約'})).toBeVisible();
  await expect(row.locator('.booking-received-summary [aria-label="複製 QA先生 的預約內容"]')).toBeVisible();
  await summary.click();
  await expect(tone).toBeVisible();
  await expect(row.getByRole('button',{name:'確認預約',includeHidden:true})).toBeHidden();
  expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
});

test('BOOKING_QUEUE_CHRONOLOGY — scheduled date and time determine visible queue order',async({page:p},info)=>{
  seedBooking(info.fixture);
  const base=info.fixture.bookings[0],date=base.bookingDate;
  const tomorrow=new Date(Date.parse(date+'T12:00:00+08:00')+86400000).toISOString().slice(0,10);
  info.fixture.bookings=[
    {...base,bookingId:'date-second',bookingDate:tomorrow,startTime:'08:00',createdAt:'2026-12-03T00:00:00Z'},
    {...base,bookingId:'later',startTime:'16:30',createdAt:'2026-12-02T00:00:00Z'},
    {...base,bookingId:'earlier',startTime:'09:20',createdAt:'2026-12-01T00:00:00Z'},
  ];
  await booking(p,'bookingAdminQueueSubtab');
  const rows=p.locator('#bookingAdminQueue > [data-booking-id]');
  await expect(rows).toHaveCount(3);
  const order=()=>p.locator('#bookingAdminQueue').evaluate(queue=>JSON.stringify(
    [...queue.children].filter(node=>node.hasAttribute('data-booking-id')).map(node=>node.dataset.bookingId)));
  await expect.poll(order).toBe(JSON.stringify(['earlier','later','date-second']));
});
async function loadBookingConfirmation(p){
  // Load the production confirmation guard omitted by the small fixture.
  await p.evaluate(()=>new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.onload=()=>resolve();script.onerror=reject;
    script.src='/admin/booking-admin-ux.js';document.head.append(script);
  }));
}

test('AC509-001 — pending cancellation appears at the stored start, independently of no-show grace',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  const startAt=p.clock?'2026-10-05T00:30:00':'2001-01-01T00:30:00';
  if(p.clock){
    await p.setViewportSize({width:390,height:844});
    await p.clock.install({time:new Date('2026-10-05T00:29:00+08:00')});
    await p.clock.pauseAt(new Date('2026-10-05T00:29:59+08:00'));
  }
  // A next-day slot belongs to the previous business date.
  Object.assign(s.bookings[0],{bookingSource:'member',bookingDate:'2026-10-04',startTime:'00:30',endTime:'01:00',startAt});
  s.noShowRisk={policy:{enabled:true,grace_minutes:15}};
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  const cancel=row.getByRole('button',{name:'取消預約',exact:true});
  if(p.clock){
    const reads=calls(s,'admin.booking.bootstrap').length;
    await p.clock.runFor(999);
    await expect(cancel).toHaveCount(0);
    await p.clock.runFor(1);
    expect(calls(s,'admin.booking.bootstrap')).toHaveLength(reads);
    await expect(row.locator('[data-no-show-id]')).toBeDisabled();
  }
  await expect(cancel).toBeEnabled();
  await expect(row.getByRole('button',{name:'確認預約',exact:true})).toBeEnabled();
  await row.locator('textarea').fill('預約人來電取消');
  await loadBookingConfirmation(p);
  const prompts=[];
  p.removeAllListeners('dialog');
  p.on('dialog',d=>{prompts.push(d.message());return prompts.length===1?d.dismiss():d.accept();});
  await cancel.click();
  expect(prompts[0]).toContain('取消預約');
  expect(prompts[0]).toContain('QA booking member');
  expect(calls(s,'admin.booking.status.update')).toHaveLength(0);
  await cancel.click();
  await expect(row).toHaveCount(0);
  await expect(p.locator('body[data-admin-booking-pending]')).toHaveCount(0);
  const writes=calls(s,'admin.booking.status.update');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload).toMatchObject({bookingId:'booking-1',status:'cancelled',expectedUpdatedAt:version,adminNote:'預約人來電取消'});
  expect(s.bookings[0].status).toBe('cancelled');
  await expect(p.locator('#bookingAdminPendingCount')).toHaveText('0');
  await p.locator('[data-booking-filter="all"]').click();
  await expect(row).toContainText('已取消');
  await expect(row.locator('[data-pending-cancel-at]')).toHaveCount(0);
});

test('AC509-002 — no pending cancellation after revocation or for an ineligible row',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  const eligible={...s.bookings[0],bookingSource:'member',startAt:'2001-01-01T15:00:00+08:00'};
  const denied=[{startAt:'invalid'},{startAt:null},{bookingSource:'phone'},{receiptSubmissionId:'receipt'},
    {requestId:'receipt-register:fake'},{cancellationRequestedAt:version},{updatedAt:null},{startAt:'2099-01-01T00:00:00Z'}];
  s.bookings=[eligible,...denied.map((extra,i)=>({...eligible,bookingId:'denied-'+i,...extra}))];
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  const cancel=row.getByRole('button',{name:'取消預約',exact:true});
  await expect(cancel).toBeEnabled();
  const blocked=p.locator('#bookingAdminQueue > details[data-booking-id^="denied-"]');
  await expect(blocked).toHaveCount(denied.length);
  await expect(blocked.locator('[data-pending-cancel-at]:not([hidden])')).toHaveCount(0);
  const apply=allowed=>p.evaluate(bookingCancel=>window.BusinessWorkspace.apply({
    business:{slug:'fixture-merchant'},features:{booking:true,membership:true,points:true,events:true,calendar:true},
    operatorCapabilities:{bookingCancel},
  }),allowed);
  await apply(false);
  await expect(cancel).toHaveCount(0);
  await apply(true);
  await expect(cancel).toBeEnabled();
  expect(calls(s,'admin.booking.status.update')).toHaveLength(0);
});

test('AC509-005 — confirmation wins while an ordinary admin holds an older pending card',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  Object.assign(s.bookings[0],{bookingSource:'member',startAt:'2001-01-01T15:00:00+08:00'});
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  const cancel=row.getByRole('button',{name:'取消預約',exact:true});
  await expect(cancel).toBeEnabled();
  Object.assign(s.bookings[0],{status:'confirmed',updatedAt:'2026-12-29T08:00:00.123456Z'});
  s.fault={action:'admin.booking.status.update',code:'BOOKING_CONFLICT',status:409,message:'預約已變更'};
  await cancel.click();
  await expect(p.locator('#bookingAdminQueueMessage')).toContainText('預約已變更');
  await expect(row).toHaveCount(0);
  await expect(p.locator('#bookingAdminConfirmedCount')).toHaveText('1');
  expect(calls(s,'admin.booking.status.update')).toHaveLength(1);
  expect(s.bookings[0].status).toBe('confirmed');
});

test('AC509-006 — acknowledged cancellation survives a failed queue reload',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  Object.assign(s.bookings[0],{bookingSource:'member',startAt:'2001-01-01T15:00:00+08:00'});
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  await loadBookingConfirmation(p);
  await p.evaluate(()=>window.addEventListener('member-admin:booking-snapshot',event=>{
    window.lastBookingSnapshot=event.detail.bookings;
  }));
  s.fault={action:'admin.booking.bootstrap',code:'UNAVAILABLE',status:503,message:'暫時無法更新'};
  await row.getByRole('button',{name:'取消預約',exact:true}).click();
  await expect(p.locator('#bookingAdminQueueMessage')).toContainText('暫時無法更新');
  await expect(row).toHaveCount(0);
  await expect(p.locator('#bookingAdminPendingCount')).toHaveText('0');
  await expect(p.locator('#bookingAdminQueueMessage')).toContainText('已取消預約');
  expect(await p.evaluate(()=>window.lastBookingSnapshot?.find(b=>b.bookingId==='booking-1')?.status)).toBe('cancelled');
  expect(calls(s,'admin.booking.status.update')).toHaveLength(1);
  expect(s.bookings[0].status).toBe('cancelled');
});

test('AC509-008 — pending cancellation leaves the other confirmed booking eligible for no-show review',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  Object.assign(s.bookings[0],{bookingSource:'member',startAt:'2001-01-01T15:00:00+08:00'});
  s.bookings.push({...s.bookings[0],bookingId:'booking-2',status:'confirmed'});
  s.noShowRisk={policy:{enabled:true,grace_minutes:15}};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="all"]').click();
  const row=await expandGeneralBooking(p);
  const other=await expandGeneralBooking(p,'booking-2');
  await loadBookingConfirmation(p);
  const noShow=other.locator('[data-no-show-id]');
  await expect(noShow).toBeEnabled();
  await row.getByRole('button',{name:'取消預約',exact:true}).click();
  await expect(row).toContainText('已取消');
  await expect(p.locator('body[data-admin-booking-pending]')).toHaveCount(0);
  await expect(noShow).toBeEnabled();
  expect(s.bookings[1].status).toBe('confirmed');
  expect(calls(s,'admin.booking.status.update')).toHaveLength(1);
});

test('AC509-009 — a read started before cancellation cannot restore pending state if the next read fails',async({page:p},info)=>{
  const s=info.fixture;
  seedBooking(s);
  Object.assign(s.bookings[0],{bookingSource:'member',startAt:'2001-01-01T15:00:00+08:00'});
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  await loadBookingConfirmation(p);
  let release;
  s.hold={action:'admin.booking.contacts',wait:new Promise(resolve=>{release=resolve;})};
  try{
    await p.evaluate(()=>window.dispatchEvent(new Event('member-admin:frontdesk-rejection-settings-updated')));
    await expect.poll(()=>s.hold===null).toBe(true);
    s.fault={action:'admin.booking.bootstrap',code:'UNAVAILABLE',status:503,message:'暫時無法更新'};
    await row.getByRole('button',{name:'取消預約',exact:true}).click();
    await expect(row).toHaveCount(0);
  }finally{release();}
  await expect(p.locator('#bookingAdminSyncStatus')).toContainText('暫時無法更新');
  await expect(row).toHaveCount(0);
  await expect(p.locator('#bookingAdminPendingCount')).toHaveText('0');
  expect(calls(s,'admin.booking.status.update')).toHaveLength(1);
  expect(s.bookings[0].status).toBe('cancelled');
});

for(const [initial,label,status] of [['pending','確認預約','confirmed'],['pending','不通過','rejected'],['confirmed','取消預約','cancelled'],['confirmed','確認服務完成','completed']])test('BOOKING_STATUS_'+status+' — UI transition, note and readback',async({page:p},info)=>{
  seedBooking(info.fixture,initial);
  if (status === 'rejected') {
    // Vacation rejection must be tied to actual participants rather than a
    // free-form reason. Include primary + secondary technician assignments.
    info.fixture.groups['booking-1'] = {partySize:2,participants:[
      {position:1,technicianId:'tech-1',technicianName:'QA primary',isPrimaryTechnician:true,items:[]},
      {position:2,technicianId:'tech-2',technicianName:'QA secondary',isPrimaryTechnician:false,items:[]},
    ]};
  }
  // A real confirmed booking has a persisted participant/item snapshot. Keep the
  // fixture valid: incomplete group data is explicitly blocked by the preview.
  if (status === 'completed') {
    const item = info.fixture.bookings[0].items[0];
    info.fixture.groups['booking-1'] = {
      partySize: 1, totalDurationMinutes: 30,
      participants: [{
        position: 1, technicianId: 'tech-1', technicianName: 'QA primary',
        isPrimaryTechnician: true, memberNote: 'QA per-person note',
        items: [{ ...item, unitPriceAmount: 300, countsTowardMembership: true }],
      }],
    };
  }
  await booking(p,'bookingAdminQueueSubtab');await p.locator('[data-booking-filter="'+initial+'"]').click();const row=await expandGeneralBooking(p);await row.locator('textarea').fill('QA admin note');await row.getByRole('button',{name:label}).click();if(status==='rejected'){
    const modal=p.locator('#bookingAdminCrudModal');
    await expect(modal).toBeVisible();
    await modal.locator('[data-submit]').click();
    await expect(modal.locator('[data-modal-message]')).toContainText('請先選擇拒絕原因');
    expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
    await modal.locator('[data-rejection-reason]').selectOption('technician_leave');
    await expect(modal.locator('[data-rejection-phone]')).toBeHidden();
    await expect(modal.locator('[data-admin-vacation-technicians]')).toBeVisible();
    await expect(modal.locator('[data-submit]')).toBeDisabled();
    await modal.locator('[data-admin-vacation-technicians] input[value="tech-2"]').check();
    await expect(modal.locator('[data-admin-vacation-preview]')).toContainText('QA secondary 技師休假');
    await expect(modal.locator('[data-submit]')).toBeEnabled();
    await modal.locator('[data-submit]').click();
  }if(status==='completed'){await expect(p.locator('#bookingAdminCrudModal')).toContainText('30 分鐘');await expect(p.locator('#bookingAdminCrudModal')).toContainText('QA per-person note');await expect(p.locator('#bookingAdminCrudModal button[type="submit"]')).toBeEnabled();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();}await expect.poll(()=>info.fixture.bookings[0].status).toBe(status);if(status==='rejected'){
    expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
    expect(calls(info.fixture,'admin.booking.reject-vacation')).toHaveLength(1);
    expect(calls(info.fixture,'admin.booking.reject-vacation')[0].payload.vacationTechnicianIds).toEqual(['tech-2']);
    expect(info.fixture.bookings[0].rejectionMemberDescription).toContain('QA secondary 技師休假');
  }await p.locator('[data-booking-filter="all"]').click();await expect(p.locator('#bookingAdminQueue')).toContainText('QA booking member');
});

test('BOOKING_REJECTION_WALKIN_GUARD — required reason, original window, inclusive adjacency and paired replacement',async({page:p},info)=>{
  seedBooking(info.fixture,'pending');
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  await row.locator('textarea').fill('現場臨時預約');
  await row.getByRole('button',{name:'不通過'}).click();
  const dialog=p.locator('#bookingAdminCrudModal');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('原預約時間');
  await expect(dialog).toContainText('原預約總時長');
  await expect(dialog.locator('[data-rejection-phone]')).toBeHidden();
  await dialog.locator('[data-submit]').click();
  await expect(dialog.locator('[data-modal-message]')).toContainText('請先選擇拒絕原因');
  expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
  expect(calls(info.fixture,'admin.booking.reject-walkin')).toHaveLength(0);
  await dialog.locator('[data-rejection-reason]').selectOption('unrecorded_phone_booking');
  await expect(dialog.locator('[data-rejection-phone]')).toBeVisible();
  await expect(dialog.locator('[data-rejection-time] option')).toHaveCount(4);
  await expect(dialog.locator('[data-rejection-time] option[value="10:30"]')).toHaveCount(1);
  await expect(dialog.locator('[data-rejection-time] option[value="10:40"]')).toHaveCount(0);
  // A forged DOM selection cannot bypass the original appointment bounds.
  await dialog.locator('[data-rejection-time]').evaluate(select=>{
    select.value='10:40';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await dialog.locator('[data-rejection-duration]').selectOption('30');
  await expect(dialog.locator('[data-modal-message]')).toContainText('原預約區間');
  await dialog.locator('[data-submit]').click();
  expect(calls(info.fixture,'admin.booking.reject-walkin')).toHaveLength(0);
  expect(info.fixture.bookings).toHaveLength(1);
  expect(info.fixture.bookings[0].status).toBe('pending');
  // Original booking ends at 10:30. Adjacency is an allowed conflict.
  await dialog.locator('[data-rejection-time]').selectOption('10:30');
  await dialog.locator('[data-rejection-duration]').selectOption('20');
  await expect(dialog.locator('[data-modal-message]')).toBeHidden();
  await dialog.locator('[data-submit]').click();
  await expect(dialog).toBeHidden();
  expect(calls(info.fixture,'admin.booking.reject-walkin')).toHaveLength(1);
  const payload=calls(info.fixture,'admin.booking.reject-walkin')[0].payload;
  expect(payload).toMatchObject({
    bookingId:'booking-1',expectedUpdatedAt:version,
    status:'rejected',rejectionReason:'unrecorded_phone_booking',
    startTime:'10:30',totalDurationMinutes:20,adminNote:'現場臨時預約'
  });
  expect(/^[0-9a-f]{8}-[0-9a-f-]{27,}$/.test(payload.requestId)).toBe(true);
  expect(info.fixture.bookings).toHaveLength(2);
  expect(info.fixture.bookings.find(b=>b.bookingId==='booking-1').status).toBe('rejected');
  const paired=info.fixture.bookings.find(b=>b.walkinRequestId===payload.requestId);
  expect(paired).toMatchObject({
    bookingSource:'phone',startTime:'10:30',totalDurationMinutes:20,status:'confirmed',sourceBookingId:'booking-1'
  });
  expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
});

for (const shouldConfirm of [false,true]) test('BOOKING_DISABLED_MEMBER_SETTLEMENT_'+shouldConfirm+' — no write without explicit confirmation',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  info.fixture.groups['booking-1']={partySize:1,participants:[{
    position:1,technicianId:'tech-1',technicianName:'QA primary',isPrimaryTechnician:true,items:info.fixture.bookings[0].items,
  }]};
  info.disabledMemberSettlement=true;
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  await (await expandGeneralBooking(p)).getByRole('button',{name:'確認服務完成'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  await modal.getByRole('button',{name:'確認完成並結算'}).click();
  const acknowledgment=modal.getByRole('button',{name:'確定結算（不發會員獎勵）'});
  await expect(acknowledgment).toBeVisible();
  await expect(modal.locator('[data-disabled-member-settlement]')).toContainText('此用戶已停用，確定要結算嗎？');
  expect(info.fixture.bookings[0].status).toBe('confirmed');
  expect(info.disabledMemberAttempts).toEqual([undefined]);
  if(shouldConfirm){
    await acknowledgment.click();
    await expect(modal).toBeHidden();
    expect(info.disabledMemberAttempts).toEqual([undefined,true]);
    expect(info.fixture.bookings[0].status).toBe('completed');
  }else{
    await modal.getByRole('button',{name:'返回'}).click();
    await expect(modal).toBeHidden();
    expect(info.disabledMemberAttempts).toEqual([undefined]);
    expect(info.fixture.bookings[0].status).toBe('confirmed');
  }
});

for(const width of [390,1280])test('BOOKING_COMPLETION_REVIEW_'+width+' — booking details, per-person items, tickets, responsive review and cancel without write',async({page:p},info)=>{
  const isRealBrowser=typeof p.setViewportSize==='function';
  if(isRealBrowser)await p.setViewportSize({width,height:860});
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.bookings[0],{totalDurationMinutes:45,endTime:'10:45',memberNote:'QA booking note'});
  const first={...info.fixture.bookings[0].items[0],unitPriceAmount:300,countsTowardMembership:true};
  const second={...first,serviceTitle:'QA second service',unitDurationMinutes:45,quantity:1,unitPriceAmount:450};
  info.fixture.groups['booking-1']={partySize:2,totalDurationMinutes:45,participants:[
    {position:1,technicianId:'tech-1',technicianName:'QA primary',isPrimaryTechnician:true,memberNote:'QA person A note',items:[first]},
    {position:2,technicianId:'tech-2',technicianName:'QA other',isPrimaryTechnician:false,memberNote:'QA person B note',items:[second]},
  ]};
  info.fixture.bookings[0].benefits=[{kind:'event',id:'coupon1',title:'QA event coupon',status:'pending'}];
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  await (await expandGeneralBooking(p)).getByRole('button',{name:'確認服務完成'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  await expect(modal.locator('.booking-completion-preview-section')).toHaveCount(3);
  await expect(modal.locator('#bookingCompletionInfoTitle')).toContainText('預約資料');
  await expect(modal.locator('#bookingCompletionItemsTitle')).toContainText('預約項目');
  await expect(modal.locator('#bookingCompletionTicketsTitle')).toContainText('票券使用資料');
  await expect(modal.locator('.booking-completion-preview-person')).toHaveCount(2);
  await expect(modal).toContainText('QA person A note');
  await expect(modal).toContainText('QA person B note');
  await expect(modal).toContainText('QA event coupon');
  await expect(modal.locator('.booking-completion-preview-grand-total')).toContainText('NT');
  if(isRealBrowser){
    const styles=await modal.evaluate(node=>{
      const card=node.querySelector('.booking-admin-modal-card'),section=node.querySelector('.booking-completion-preview-section'),context=node.querySelector('.booking-completion-preview-context');
      return {modalParent:node.parentElement===document.body,cardWidth:card.getBoundingClientRect().width,viewportWidth:innerWidth,sectionBackground:getComputedStyle(section).backgroundColor,contextDisplay:getComputedStyle(context).display};
    });
    expect(styles.modalParent).toBe(true);
    expect(styles.cardWidth).toBeLessThanOrEqual(styles.viewportWidth);
    expect(styles.contextDisplay).toBe('grid');
    expect(styles.sectionBackground).not.toBe('rgba(0, 0, 0, 0)');
  }
  await modal.getByRole('button',{name:'返回'}).click();
  await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.status.complete')).toHaveLength(0);
});

for(const mode of ['register','dismiss'])test('BOOKING_ACCESSIBLE_'+mode+' — receipt review, submit, history and filters',async({page:p},info)=>{
  const receipt={receiptId:'receipt-1',memberId:'member-1',memberName:'QA Member',memberCode:'TEST1',createdAt:version,updatedAt:version,status:'awaiting_review',reviewStatus:'pending'};info.fixture.submissions=[receipt];info.fixture.accessibleRecords=[receipt];await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('#accessibleAdminQueueList button').click();await expect(p.locator('#accessibleAdminModal')).toBeVisible();
  if(mode==='dismiss')await click(p,'accessibleAdminDismiss');else{await selectSnapshotService(p);await p.locator('[data-snapshot-participant="1"] [data-service-id="service-1"] [data-minutes]').fill('60');await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');await fill(p,'accessibleAdminNote','QA review');await click(p,'accessibleAdminSubmit');}
  await expect(p.locator('#accessibleAdminModal')).toBeHidden();expect(calls(info.fixture,'admin.booking.receipt.'+mode)).toHaveLength(1);
  if(mode==='register'){await expect(p.locator('#accessibleAdminQueueList')).toContainText('60 分鐘');await p.locator('#accessibleAdminQueueList button').click();await expect(p.locator('#accessibleAdminRecordStats')).toContainText('60 分鐘');await click(p,'accessibleAdminRecordClose');}
  for(const f of ['pending','completed','all']){await p.locator('[data-accessible-filter="'+f+'"]').click();await expect(p.locator('[data-accessible-filter="'+f+'"]').first()).toHaveAttribute('aria-selected','true');}
});

for(const code of ['CONFLICT','API_RESPONSE_UNCERTAIN','ADMIN_FORBIDDEN'])test('WRITE_FAILURE_'+code+' — denied card save cannot look successful or erase input',async({page:p},info)=>{
  await openCard(p);info.fixture.fault={action:'admin.pointcards.save',code};await click(p,'saveCardButton');await expect(p.locator('#cardFormMessage')).toBeVisible();await expect(p.locator('#cardTitle')).toHaveValue('QA new card');expect(info.fixture.cards).toHaveLength(2);await expect(p.locator('#cardId')).toHaveValue('');if(code==='API_RESPONSE_UNCERTAIN')await expect(p.locator('#saveCardButton')).toBeDisabled();else await expect(p.locator('#saveCardButton')).toBeEnabled();
});
test('INVALID_EDITORS — required titles, duplicate thresholds, date ranges and unsafe URLs never write',async({page:p},info)=>{
  await openCard(p);await fill(p,'cardTitle','');await click(p,'saveCardButton');await expect(p.locator('#cardFormMessage')).toBeVisible();expect(calls(info.fixture,'admin.pointcards.save')).toHaveLength(0);await fill(p,'cardTitle','QA invalid duplicate');await click(p,'addRewardButton');await p.locator('#rewardRows [data-field="ticketTemplateId"]').nth(1).selectOption('ticket-1');await p.locator('#rewardRows [data-field="thresholdStamps"]').nth(1).fill('5');await click(p,'saveCardButton');await expect(p.locator('#cardFormMessage')).toContainText('每個點數');expect(calls(info.fixture,'admin.pointcards.save')).toHaveLength(0);await p.locator('#cardEditorModal .editor-modal-close').click();
  await openEvent(p);await fill(p,'eventTicketStartsOn','2099-02-02');await fill(p,'eventTicketEndsOn','2099-01-01');await click(p,'saveEventTicketButton');await expect(p.locator('#eventTicketFormMessage')).toBeVisible();expect(calls(info.fixture,'admin.event-tickets.save')).toHaveLength(0);await p.locator('#eventTicketEditorModal .editor-modal-close').click();
  await openCalendar(p);await fill(p,'calendarItemLinkLabel','QA');await fill(p,'calendarItemLinkUrl','javascript:alert(1)');await click(p,'saveCalendarItemButton');await expect(p.locator('#calendarItemFormMessage')).toContainText('HTTPS');expect(calls(info.fixture,'admin.calendar-items.save')).toHaveLength(0);
});

for(const scope of ['template','event'])test('LOCATION_'+scope+' — search, select, rename, radius, adjust, clear, remove and persist',async({page:p},info)=>{
  const event=scope==='event',prefix=event?'eventTicket':'ticket';
  if(event)await openEvent(p);else{await click(p,'cardsTab');await click(p,'ticketSettingsTab');await click(p,'newTicketButton');await fill(p,'ticketTitle','QA GPS template');await select(p,'ticketStatus','draft');for(const id of ['ticketDescription','ticketUsageMethod','ticketUsageInstructions'])await fill(p,id,'QA required');}
  await p.locator('#'+prefix+'RequiresLocation').check();await fill(p,prefix+'AddressSearch','QA Taipei');await click(p,prefix+'AddressSearchButton');await p.locator('#'+prefix+'AddressResults button').first().click();await fill(p,prefix+'LocationDraftName','QA first location');await fill(p,prefix+'LocationDraftRadius','200');await click(p,event?'addEventTicketLocationButton':'addTicketLocationButton');
  const row=p.locator('#'+prefix+'LocationRows .coupon-location-row');await expect(row).toHaveCount(1);await row.getByRole('button',{name:'查看範圍',exact:true}).click();await row.getByRole('button',{name:'調整位置／範圍'}).click();await fill(p,prefix+'LocationDraftRadius','300');await click(p,event?'addEventTicketLocationButton':'addTicketLocationButton');await row.locator('input[type="text"]').fill('QA saved location');
  let releaseLocation;if(!event)info.fixture.hold={action:'admin.tickets.save',wait:new Promise(resolve=>{releaseLocation=resolve;})};
  await click(p,event?'saveEventTicketButton':'saveTicketButton');
  if(!event){try{await expect(p.locator('#ticketForm')).toHaveAttribute('inert','');}finally{releaseLocation();}}
  const saved=()=>event?info.fixture.eventTickets[0]:info.fixture.tickets.find(t=>t.title==='QA GPS template');await expect.poll(()=>saved()?.redemptionLocations?.[0]?.radiusMeters).toBe(300);expect(saved().requiresLocation).toBe(true);
// The test transport updates its fixture before the async save handler runs
// loadEventTicketForm() and refreshAfterSuccessfulWrite(). Wait for the real
// UI save completion or that late refresh can clear a newly opened draft.
await expect(p.locator(event?'#saveEventTicketButton':'#saveTicketButton')).toBeEnabled();
await row.getByRole('button',{name:'調整位置／範圍'}).click();
await expect(p.locator('#'+prefix+'LocationDraft')).toBeVisible();
await click(p,event?'clearEventTicketLocationDraftButton':'clearTicketLocationDraftButton');await expect(p.locator('#'+prefix+'LocationDraft')).toBeHidden();await row.getByRole('button',{name:'刪除',exact:true}).click();await expect(row).toHaveCount(0);await p.locator('#'+prefix+'RequiresLocation').uncheck();await click(p,event?'saveEventTicketButton':'saveTicketButton');await expect.poll(()=>saved()?.requiresLocation).toBe(false);
});
for(const scope of ['template','event'])test('LOTTERY_EDITOR_'+scope+' — add/delete prizes, reject invalid total and evenly balance',async({page:p},info)=>{
  const event=scope==='event',prefix=event?'eventTicket':'ticket',cap=event?'EventTicket':'Ticket';
  if(event)await openEvent(p,'lottery');else{await click(p,'cardsTab');await click(p,'ticketSettingsTab');await click(p,'newTicketButton');await fill(p,'ticketTitle','QA lottery');await select(p,'ticketType','lottery');await select(p,'ticketStatus','draft');for(const id of ['ticketDescription','ticketUsageMethod','ticketUsageInstructions'])await fill(p,id,'QA required');}
  await p.locator('#'+prefix+'PrizeRows [data-field="'+prefix+'PrizeTitle"]').fill('Prize A');await click(p,'add'+cap+'PrizeButton');await p.locator('#'+prefix+'PrizeRows [data-field="'+prefix+'PrizeTitle"]').nth(1).fill('Prize B');await p.locator('#'+prefix+'PrizeRows [data-field="'+prefix+'PrizeRate"]').first().fill('30');await click(p,'save'+cap+'Button');await expect(p.locator('#'+prefix+'FormMessage')).toBeVisible();expect(calls(info.fixture,event?'admin.event-tickets.save':'admin.tickets.save')).toHaveLength(0);
  await click(p,'balance'+cap+'PrizesButton');await expect(p.locator('#'+prefix+'PrizeTotal')).toContainText('100%');
  let releaseTicket;if(!event)info.fixture.hold={action:'admin.tickets.save',wait:new Promise(resolve=>{releaseTicket=resolve;})};
  await click(p,'save'+cap+'Button');
  if(!event){try{await expect(p.locator('#ticketPrizeRows [data-remove-ticket-prize]').nth(1)).toBeDisabled();}finally{releaseTicket();}await expect(p.locator('#saveTicketButton')).toBeEnabled();}
  await expect.poll(()=>calls(info.fixture,event?'admin.event-tickets.save':'admin.tickets.save').length).toBe(1);await expect(p.locator('#save'+cap+'Button')).toBeEnabled();await expect(p.locator('#'+prefix+'PrizeRows > div')).toHaveCount(2);await p.locator('#'+prefix+'PrizeRows [data-remove-'+(event?'event-ticket':'ticket')+'-prize]').nth(1).click();await expect(p.locator('#'+prefix+'PrizeRows > div')).toHaveCount(1);await click(p,'balance'+cap+'PrizesButton');
});
for(const mode of ['any','all'])test('SERVICE_RULE_'+mode+' — save concrete service restrictions on reward and event',async({page:p},info)=>{
  await openCard(p);const row=p.locator('#rewardRows [data-reward-row]');await row.locator('[data-field="requiredServiceMatchMode"]').selectOption(mode);await row.locator('input[value="service-1"]').check();await click(p,'saveCardButton');await expect.poll(()=>info.fixture.cards.find(c=>c.title==='QA new card')?.rewards[0]?.requiredServiceMatchMode).toBe(mode);expect(info.fixture.cards.find(c=>c.title==='QA new card').rewards[0].requiredServiceIds).toEqual(['service-1']);await p.locator('#cardEditorModal .editor-modal-close').click();
  await openEvent(p);await select(p,'eventTicketRequiredServiceMatchMode',mode);await p.locator('#eventTicketRequiredServiceIds input[value="service-2"]').check();await click(p,'saveEventTicketButton');await expect.poll(()=>info.fixture.eventTickets[0]?.requiredServiceMatchMode).toBe(mode);expect(info.fixture.eventTickets[0].requiredServiceIds).toEqual(['service-2']);
});
for(const [caseId, width] of [['SERVICE_RULE_groups',1280],['SERVICE_RULE_groups_mobile',320]])test(caseId+' — grouped alternatives survive save/reload for points and events',async({page:p},info)=>{
  if (typeof p.setViewportSize === 'function') await p.setViewportSize({width,height:900}); // DOM replay driver is viewport-agnostic; Chromium tests real mobile width.
  await openCard(p);
  const reward=p.locator('#rewardRows [data-reward-row]').first();
  await reward.locator('[data-field="requiredServiceMatchMode"]').selectOption('groups');
  const groups=reward.locator('[data-reward-required-service-groups]');
  await expect(groups).toBeVisible();
  await groups.locator('[data-service-combination]').first().locator('input[value="service-1"]').check();
  await groups.locator('[data-service-combination]').first().locator('input[value="service-2"]').check();
  await groups.locator('.ticket-service-group-add').click();
  await expect(groups.locator('[data-service-combination]')).toHaveCount(2);
  await groups.locator('[data-service-combination]').nth(1).locator('input[value="service-2"]').check();
  await click(p,'saveCardButton');
  const savedCard=()=>info.fixture.cards.find(c=>c.title==='QA new card');
  await expect.poll(()=>savedCard()?.rewards[0]?.requiredServiceGroups).toEqual([['service-1','service-2'],['service-2']]);
  await expect(reward.locator('[data-reward-required-service-groups] [data-service-combination]')).toHaveCount(2);
  await p.locator('#cardEditorModal .editor-modal-close').click();

  await openEvent(p);
  await select(p,'eventTicketRequiredServiceMatchMode','groups');
  const eventGroups=p.locator('#eventTicketRequiredServiceGroups');
  await expect(eventGroups).toBeVisible();
  await eventGroups.locator('[data-service-combination]').first().locator('input[value="service-1"]').check();
  await eventGroups.locator('[data-service-combination]').first().locator('input[value="service-2"]').check();
  await eventGroups.locator('.ticket-service-group-add').click();
  await eventGroups.locator('[data-service-combination]').nth(1).locator('input[value="service-1"]').check();
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets[0]?.requiredServiceGroups).toEqual([['service-1','service-2'],['service-1']]);
  await expect(eventGroups.locator('[data-service-combination]')).toHaveCount(2);
  const dimensions=await eventGroups.evaluate(el=>({scroll:el.scrollWidth,viewport:el.clientWidth}));
  expect(dimensions.scroll <= dimensions.viewport + 2).toBe(true);
});
test('BOOKING_ITEMS — reject empty selection, change quantities, save and reopen',async({page:p},info)=>{
  await p.setViewportSize?.({width:320,height:740});
  seedBooking(info.fixture);info.fixture.services[0].title='非常長的合成服務項目名稱用於驗證手機文字正常換行';seedServiceDisplayOrder(info.fixture);
  await booking(p,'bookingAdminQueueSubtab');
  await (await expandGeneralBooking(p)).getByRole('button',{name:'修改服務項目'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  await assertServiceDisplayOrder(modal.locator('.booking-editable-service-list').first());
  const selected=modal.locator('[data-editable-selected]');
  await expect(selected.locator('[data-booking-service="service-1"]')).toBeChecked();
  await expect(selected.getByRole('button',{name:/移除/})).toBeVisible();
  if(typeof p.setViewportSize==='function')expect(await selected.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  const remove=selected.getByRole('button',{name:/移除/});
  await remove.focus();
  if(typeof remove.press==='function')await remove.press('Enter');
  else await remove.evaluate(button=>button.click());
  await expect(modal.locator('[data-booking-service="service-1"]')).not.toBeChecked();
  const restored=modal.locator('.booking-service-category').filter({has:p.locator('[data-booking-service="service-1"]')});
  await expect(typeof p.setViewportSize==='function'?restored.locator('.service-category-trigger'):restored.locator('[data-editable-service-row]').filter({has:p.locator('[data-booking-service="service-1"]')}).getByRole('button',{name:/增加/})).toBeFocused();
  await modal.locator('button[type="submit"]').click();
  await expect(p.locator('[data-modal-message]')).toContainText('至少');
  expect(calls(info.fixture,'admin.booking.items.update')).toHaveLength(0);
  const category=modal.locator('.booking-service-category').filter({has:p.locator('[data-booking-service="service-2"]')});
  if(typeof p.setViewportSize==='function')await category.locator('.service-category-trigger').click();
  await category.locator('[data-editable-service-row]').filter({has:p.locator('[data-booking-service="service-2"]')}).getByRole('button',{name:/增加/}).click();
  await selected.locator('[data-booking-quantity="service-2"]').selectOption('2');
  await modal.locator('button[type="submit"]').click();
  await expect(modal).toBeHidden();
  await (await expandGeneralBooking(p)).getByRole('button',{name:'修改服務項目'}).click();
  await expect(selected.locator('[data-booking-quantity="service-2"]')).toHaveValue('2');
  expect(info.fixture.bookings[0].startTime).toBe('10:00');

});
test('BOOKING_BENEFITS — owned points/event select, limit refusal, save, reopen and remove',async({page:p},info)=>{
  seedBooking(info.fixture);info.fixture.benefitCatalog={pointTicketMaxPerRedemption:1,eventTicketMaxPerDay:1,items:[{kind:'points',id:'p1',selectionId:'p1',selectable:true,title:'QA points 1',cardId:'card-1',pointCost:1,pointBalance:5},{kind:'points',id:'p2',selectionId:'p2',selectable:true,title:'QA points 2',cardId:'card-1',pointCost:1,pointBalance:5},{kind:'event',id:'e1',selectionId:'e1',selectable:true,title:'QA owned event'},{kind:'event',id:'offer',selectionId:'',selectable:true,title:'QA unclaimed offer'}]};
  await booking(p,'bookingAdminQueueSubtab');const edit=(await expandGeneralBooking(p)).getByRole('button',{name:'修改預約票券'});await edit.click();await p.locator('[data-booking-benefit-id="p1"]').check();await p.locator('[data-booking-benefit-id="p2"]').check();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('[data-modal-message]')).toContainText('最多');expect(calls(info.fixture,'admin.booking.benefits.update')).toHaveLength(0);await p.locator('[data-booking-benefit-id="p2"]').uncheck();await p.locator('[data-booking-benefit-id="e1"]').check();await expect(p.locator('[data-booking-benefit-rows] label').filter({hasText:'QA unclaimed offer'}).locator('input')).toBeDisabled();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();expect(info.fixture.bookings[0].benefits).toHaveLength(2);await edit.click();await p.locator('[data-booking-benefit-id="p1"]').uncheck();await p.locator('[data-booking-benefit-id="e1"]').uncheck();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect.poll(()=>info.fixture.bookings[0].benefits.length).toBe(0);
});
test('BOOKING_PARTICIPANTS — per-person items and technician edits with duplicate/primary validation',async({page:p},info)=>{
  await p.setViewportSize?.({width:320,height:740});
  seedBooking(info.fixture);info.fixture.groups['booking-1']={partySize:2,participants:[{position:1,technicianId:'tech-1',technicianName:'QA primary',items:info.fixture.bookings[0].items},{position:2,technicianId:'tech-2',technicianName:'QA secondary',items:info.fixture.bookings[0].items}]};
  info.fixture.services.find(service=>service.serviceId==='service-1').serviceType='腳底';
  info.fixture.services.find(service=>service.serviceId==='service-2').serviceType='指壓';
  info.fixture.serviceTypes=[{id:'type-body',name:'指壓',sortOrder:0,updatedAt:version},{id:'type-foot',name:'腳底',sortOrder:1,updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await (await expandGeneralBooking(p)).getByRole('button',{name:'修改此位項目'}).nth(1).click();
  const form=p.locator('#bookingAdminCrudModal');
  const foot=form.getByRole('region',{name:'腳底服務'}), body=form.getByRole('region',{name:'指壓服務'});
  await expect(foot.locator('input[value="service-1"]')).toBeChecked();
  await expect(body).toHaveAttribute('data-service-type-color',/^\d+$/);
  if(typeof p.setViewportSize==='function')await body.locator('.service-category-trigger').click();
  await body.getByRole('button',{name:/增加/}).click();
  const selected=form.locator('[data-editable-selected]');
  await expect(selected.locator('input[value="service-2"]')).toBeChecked();
  expect(Array.from(await selected.evaluate(el=>[...el.querySelectorAll('.service-type-group')].map(x=>x.getAttribute('aria-label'))))).toEqual(['指壓服務','腳底服務']);
  await selected.locator('[data-editable-service-row]').filter({has:p.locator('input[value="service-2"]')}).locator('select').selectOption('2');
  await p.locator('#bookingAdminCrudModal button[type="submit"]').click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(info.fixture.groups['booking-1'].participants[1].items).toHaveLength(2);
  expect(info.fixture.groups['booking-1'].participants[1].items.find(i=>i.serviceId==='service-2').quantity).toBe(2);
  expect(calls(info.fixture,'admin.booking.participants.items.update').at(-1).payload.participants[1].items).toEqual([{serviceId:'service-1',quantity:1},{serviceId:'service-2',quantity:2}]);
  expect(info.fixture.groups['booking-1'].participants[0].items).toHaveLength(1);
  expect(info.fixture.groups['booking-1'].participants[0].items[0].quantity).toBe(1);
  await p.locator('#bookingAdminQueue').getByRole('button',{name:'修改此位技師'}).nth(1).click();await p.locator('[data-participant-technician]').selectOption('tech-1');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('[data-modal-message]')).toContainText('不可重複');await p.locator('[data-participant-technician]').selectOption('');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();expect(info.fixture.groups['booking-1'].participants[1].technicianId).toBe('');
  await p.locator('#bookingAdminQueue').getByRole('button',{name:'修改此位技師'}).first().click();await p.locator('[data-participant-technician]').selectOption('');await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('[data-modal-message]')).toContainText('活動專屬技師');
});
test('BOOKING_PARTICIPANTS_SOLO — required primary is the only single booking assignment',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1'});
  info.fixture.groups['booking-1']={partySize:1,participants:[
    {position:1,gender:'female',technicianId:'tech-2',technicianName:'QA secondary',items:info.fixture.bookings[0].items},
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  await (await expandGeneralBooking(p)).getByRole('button',{name:'修改此位技師'}).click();
  const select=p.locator('[data-participant-technician]');
  await expect(select).toHaveValue('tech-1',{timeout:1500});
  await expect(select.locator('option[value="tech-2"]')).toHaveCount(0);
  await expect(select.locator('option[value=""]')).toHaveCount(0);
  await expect(select).toBeDisabled();
  await p.locator('#bookingAdminCrudModal [data-cancel]').click();
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')).toHaveLength(0);
});

test('BOOKING_PARTICIPANTS_SOLO_ITEMS — only compatible services can be chosen for the primary',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1'});
  info.fixture.technicians[0].gender='male';
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  info.fixture.groups['booking-1']={partySize:1,participants:[
    {position:1,gender:'female',technicianId:'tech-1',technicianName:'QA primary',items:info.fixture.bookings[0].items},
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  await (await expandGeneralBooking(p)).getByRole('button',{name:'修改此位項目'}).click();
  const rows=p.locator('[data-participant-item-rows]');
  await expect(rows.locator('input[value="service-1"]')).toBeChecked();
  await expect(rows.locator('input[value="service-2"]')).toHaveCount(0,{timeout:1500});
  await p.locator('#bookingAdminCrudModal [data-cancel]').click();
  expect(calls(info.fixture,'admin.booking.participants.items.update')).toHaveLength(0);
});

test('BOOKING_PARTICIPANTS_SOLO_LEGACY — repair incompatible stored service before primary reassignment',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:844});
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1'});
  Object.assign(info.fixture.technicians[0],{gender:'male',allowedServiceIds:['service-1','service-3']});
  Object.assign(info.fixture.technicians[1],{gender:'female',allowedServiceIds:['service-1','service-2']});
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  info.fixture.services.push({...info.fixture.services[0],serviceId:'service-3',title:'QA primary-only'});
  info.fixture.groups['booking-1']={partySize:1,participants:[{
    position:1,gender:'female',technicianId:'tech-2',technicianName:'QA secondary',
    items:[{...info.fixture.bookings[0].items[0],serviceId:'service-2'}],
  }]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  const card=await expandGeneralBooking(p);
  await card.getByRole('button',{name:'修改此位項目'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  const rows=modal.locator('[data-participant-item-rows]');
  await expect(modal).toBeVisible();
  await expect(rows.locator('input[value="service-2"]')).toHaveCount(0);
  await expect(rows.locator('input[value="service-3"]')).toHaveCount(0);
  await expect(rows.locator('.service-category-trigger')).toHaveCount(1);
  await expect(rows.locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
  if(typeof p.setViewportSize==='function'){
    await expect(rows.getByRole('button',{name:/增加/})).toBeHidden();
    await rows.locator('.service-category-trigger').click();
  }
  await rows.getByRole('button',{name:/增加/}).click();
  await expect(rows.locator('[data-editable-selected] input[value="service-1"]')).toBeChecked();
  await expect(rows.locator('[data-editable-selected]').getByRole('button',{name:/移除/})).toBeVisible();
  await modal.locator('button[type="submit"]').click();
  await expect(modal).toBeHidden();
  expect(info.fixture.groups['booking-1'].participants[0].technicianId).toBe('tech-2');
  expect(info.fixture.groups['booking-1'].participants[0].items.map(item=>item.serviceId)).toEqual(['service-1']);
  await card.getByRole('button',{name:'修改此位技師'}).click();
  await expect(modal.locator('[data-participant-technician]')).toHaveValue('tech-1');
  await modal.locator('button[type="submit"]').click();
  await expect(modal).toBeHidden();
  expect(info.fixture.groups['booking-1'].participants[0].technicianId).toBe('tech-1');
});

for(const status of ['pending','confirmed'])test('BOOKING_CANCELLATION_RETIRED_'+status+' — withdrawn legacy application preserves booking, no review UI or write',async({page:p},info)=>{
  seedBooking(info.fixture,status);
  Object.assign(info.fixture.bookings[0],{cancellationRequestedAt:version,cancellationReviewedAt:version,cancellationDecision:null});
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="'+status+'"]').click();
  await expect(p.locator('#bookingCancellationRequestFilter')).toHaveCount(0);
  await expect(p.locator('#bookingCancelledFilter')).toBeVisible();
  await expect(p.locator('#bookingAdminQueue')).not.toContainText('取消申請');
  expect(info.fixture.bookings[0].status).toBe(status);
  expect(calls(info.fixture,'admin.approve')).toHaveLength(0);
  expect(calls(info.fixture,'admin.reject')).toHaveLength(0);
});
test('BOOKING_RECEIPT — open signed receipt, inspect summary, close and clear URL',async({page:p},info)=>{
  seedBooking(info.fixture);info.fixture.receipts=[{receiptId:'r1',bookingId:'booking-1',status:'bound',boundAt:version}];await booking(p,'bookingAdminQueueSubtab');await (await expandGeneralBooking(p)).locator('[data-admin-booking-receipt-control]').click();await expect(p.locator('#adminBookingReceiptModal')).toBeVisible();await expect(p.locator('#adminBookingReceiptImage')).toHaveAttribute('src','https://fixture.supabase.co/storage/v1/object/sign/booking-receipts/qa.svg?token=fixture');await click(p,'adminBookingReceiptClose');await expect(p.locator('#adminBookingReceiptModal')).toBeHidden();expect(calls(info.fixture,'admin.booking.receipt.url')).toHaveLength(1);await expect(p.locator('#adminBookingReceiptImage')).not.toHaveAttribute('src','https://fixture.supabase.co/storage/v1/object/sign/booking-receipts/qa.svg?token=fixture');
});

// Contract migration: these scenarios used to require a synthetic-user tab which
// is intentionally removed from production. Exercise the *actual* admin handlers
// through the normal real-member UI with in-memory fixture members, never a live
// identity or production write. Other runner definitions execute unchanged.
const retiredMemberRunnerKeys=new Set([
  'ADMIN_MEMBER_DIRECTORY_CONTROLS','ADMIN_MEMBER_USAGE_LOGS','ADMIN_MEMBER_MODALS',
  'ADMIN_TEST_MEMBER_PROFILE_EDIT','ADMIN_GRANT_NOTIFICATION_CONTROLS','ADMIN_SERVICE_GRANT_JOURNEY'
]);
async function runRetiredMemberContract(p,info,key){
  const fixture=info.fixture;
  await expect(p.locator('#testMembersSubtab')).toHaveCount(0);
  await expect(p.locator('#memberUsageKind')).toHaveCount(0);
  if(key==='ADMIN_MEMBER_DIRECTORY_CONTROLS'){
    await expect(p.locator('#memberTableBody tr')).toHaveCount(2);
    await click(p,'memberNextPageButton');await expect(p.locator('#memberTableBody')).toContainText('TEST3');
    await click(p,'memberPrevPageButton');await expect(p.locator('#memberTableBody')).toContainText('TEST1');
    await fill(p,'memberSearch','TEST2');await expect(p.locator('#memberTableBody tr')).toHaveCount(1);
    await fill(p,'memberSearch','');await expect(p.locator('#memberTableBody tr')).toHaveCount(2);
    expect(calls(fixture,'admin.members.list').every(call=>call.payload.memberKind==='real')).toBe(true);
    return;
  }
  if(key==='ADMIN_MEMBER_USAGE_LOGS'){
    await click(p,'memberUsageTab');await expect(p.locator('#memberUsagePanel')).toBeVisible();
    await expect(p.locator('#memberUsageSelect')).toBeEnabled();
    const selected=await p.locator('#memberUsageSelect').evaluate(el=>el.options[1]?.value||'');
    expect(selected).not.toBe('');
    await select(p,'memberUsageSelect',selected);
    await expect(p.locator('#memberUsageSelectedLabel')).toContainText('·');
    for(const category of ['all','presence','pointCards','eventTickets','calendar','bookings']){
      const control=p.locator('#memberUsagePanel [data-record-filter="'+category+'"]');
      await control.click();await expect(control).toHaveAttribute('aria-selected','true');
    }
    await expect(p.locator('[data-record-filter="testAutomation"]')).toHaveCount(0);
    expect(calls(fixture,'admin.members.list').every(call=>call.payload.memberKind==='real')).toBe(true);
    return;
  }
  if(key==='ADMIN_MEMBER_MODALS'){
    await openMember360(p);await expect(p.locator('#memberRecordsModal')).toBeVisible();
    await p.getByRole('button',{name:'狀態'}).click();await expect(p.locator('#memberModal')).toBeVisible();
    await click(p,'cancelMemberButton');await expect(p.locator('#memberModal')).toBeHidden();
    await p.getByRole('button',{name:'＋ 發放'}).click();await expect(p.locator('#grantModal')).toBeVisible();
    await click(p,'cancelGrantButton');await expect(p.locator('#grantModal')).toBeHidden();
    await click(p,'closeMemberRecordsModal');await expect(p.locator('#memberRecordsModal')).toBeHidden();
    expect(calls(fixture,'admin.member.update')).toHaveLength(0);expect(fixture.grants).toHaveLength(0);
    return;
  }
  if(key==='ADMIN_TEST_MEMBER_PROFILE_EDIT'){
    await openMember(p);
    for(const id of ['memberIsTestAccount','memberTestProfileFields','memberDisplayName','memberSurname','memberBirthday','memberPhone']){
      await expect(p.locator('#'+id)).toHaveCount(0);
    }
    await select(p,'memberStatus','disabled');await click(p,'saveMemberButton');
    await expect(p.locator('#memberModal')).toBeHidden();
    await p.getByRole('button',{name:'狀態'}).click();await expect(p.locator('#memberStatus')).toHaveValue('disabled');
    await select(p,'memberStatus','active');await click(p,'saveMemberButton');
    // A second save is asynchronous: observe both actual API writes before inspecting their payloads.
    await expect.poll(()=>calls(fixture,'admin.member.update').length).toBe(2);
    const writes=calls(fixture,'admin.member.update');
    expect(writes).toHaveLength(2);
    expect(writes.every(c=>!Object.hasOwn(c.payload,'profile'))).toBe(true);
    expect(fixture.members[0].status).toBe('active');
    return;
  }
  if(key==='ADMIN_GRANT_NOTIFICATION_CONTROLS'){
    await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();
    await expect(p.locator('#grantModal')).toBeVisible();
    for(const mode of ['scheduled','none','immediate']){
      const option=p.locator('input[name="grantNotificationMode"][value="'+mode+'"]');
      await option.check();await expect(option).toBeChecked();
    }
    await expect(p.locator('#grantTestNotificationNote')).toHaveCount(0);
    await click(p,'cancelGrantButton');await expect(p.locator('#grantModal')).toBeHidden();
    expect(fixture.grants).toHaveLength(0);
    return;
  }
  if(key==='ADMIN_SERVICE_GRANT_JOURNEY'){
    await serviceGrant(p);
    await p.locator('#grantServiceList [data-service-grant-id]').first().check();
    await expect(p.locator('#previewServiceGrantButton')).toHaveCount(0);
    await expect(p.locator('#grantServicePreview')).toContainText('分鐘');
    await expect(p.locator('#saveGrantButton')).toBeEnabled();
    await click(p,'saveGrantButton');await expect(p.locator('#grantModal')).toBeHidden();
    expect(calls(fixture,'admin.service-grants.preview')).toHaveLength(1);
    expect(calls(fixture,'admin.service-grants.add')).toHaveLength(1);
    expect(fixture.grants).toHaveLength(1);
    expect(fixture.members[0].serviceMinutesTotal).toBe(30);
    return;
  }
  throw new Error('Missing migrated member runner contract: '+key);
}

// Execute the registered production runner nodes, not copies of their logic.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const runtimeKeys=['ADMIN_MEMBER_DIRECTORY_CONTROLS','ADMIN_MEMBER_USAGE_LOGS','ADMIN_BOOKING_NO_SHOW_CONTROLS','ADMIN_MEMBER_MODALS','ADMIN_TEST_MEMBER_PROFILE_EDIT','ADMIN_GRANT_NOTIFICATION_CONTROLS','ADMIN_SERVICE_GRANT_JOURNEY','ADMIN_SETTINGS_COPY_CONTROLS','ADMIN_CALENDAR_EVENT_CRUD','ADMIN_EVENT_CALENDAR_SYNC','ADMIN_TIER_EDITOR_JOURNEY','ADMIN_TERMS_EDITOR_JOURNEY','ADMIN_CARD_EDITOR_OPTIONS','ADMIN_CARD_SORT_JOURNEY','ADMIN_EVENT_AUDIENCE_JOURNEY','ADMIN_CALENDAR_NAVIGATION','ADMIN_BOOKING_BATCH_EDITOR','ADMIN_CALENDAR_SCOPED_CONTROLS','ADMIN_CALENDAR_CRUD','ADMIN_FIXED_DRAFT_BIRTHDAY_MONTH','ADMIN_FIXED_DRAFT_WEEKLY','ADMIN_FIXED_DRAFT_MONTHLY','ADMIN_FIXED_DRAFT_YEARLY'];
async function loadRuntime(p){
  await p.evaluate(fs.readFileSync(path.join(root,'e2e-scenario-graph.js'),'utf8'));
  await p.evaluate(fs.readFileSync(path.join(root,'admin/e2e-control.js'),'utf8').replace('  window.MemberAdminE2EControl =','  window.qaRuntime={adminDefinitions,state};\n  window.MemberAdminE2EControl ='));
  await p.evaluate(()=>{window.qaRuntime.state.adminTestAccount={memberId:'member-1',memberCode:'TEST1',lineUserId:'test:member-1'};const s=window.MemberAdminSession.get();window.MemberAdminSession.establish({...s.config,supabaseUrl:'https://fixture.supabase.co'},s.idToken);});
}
for(const key of runtimeKeys)test('RUNNER_'+key+' — real handler journey or migrated retirement contract',async({page:p},info)=>{
  info.setTimeout(45000);
  if(retiredMemberRunnerKeys.has(key)){
    await runRetiredMemberContract(p,info,key);
    return;
  }
  await loadRuntime(p);
  const result=await p.evaluate(async key=>{const node=window.qaRuntime.adminDefinitions('full',['member','points','event','calendar','integration','booking']).find(n=>n.key===key);return node.run();},key);
  expect(result.status,JSON.stringify(result)).toBe('passed');
  if(['ADMIN_MEMBER_MODALS','ADMIN_TEST_MEMBER_PROFILE_EDIT','ADMIN_GRANT_NOTIFICATION_CONTROLS','ADMIN_SERVICE_GRANT_JOURNEY'].includes(key)){for(const id of ['memberModal','grantModal','memberRecordsModal'])await expect(p.locator('#'+id)).toBeHidden();}
  if(key.includes('FIXED_DRAFT')){expect(info.fixture.templates).toHaveLength(0);expect(calls(info.fixture,'admin.fixed-tickets.run')).toHaveLength(0);expect(calls(info.fixture,'admin.fixed-tickets.save').every(c=>c.payload.template.status==='draft'&&!c.payload.template.notifyLine&&!c.payload.template.calendarEnabled)).toBe(true);}
});

test('RUNNER_MEMBER_MODAL_FAILURE — failed member-history load exposes error without enabling writes',async({page:p},info)=>{
  info.fixture.fault={action:'admin.member-records.list',code:'RECORDS_UNAVAILABLE'};
  await p.locator('[data-action="view-records"]').first().click();
  await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await expect(p.locator('#memberRecordsModalMessage')).toContainText('QA rejected write');
  await expect(p.locator('#memberModal')).toBeHidden();
  await expect(p.locator('#grantModal')).toBeHidden();
  expect(calls(info.fixture,'admin.member.update')).toHaveLength(0);
  expect(info.fixture.grants).toHaveLength(0);
  await click(p,'closeMemberRecordsModal');
  await expect(p.locator('#memberRecordsModal')).toBeHidden();
});

test('CALENDAR_BONUS — retired controls absent; activities and holidays still save safely',async({page:p},info)=>{
  // Verify the actual DOM, not just whether obsolete form controls are disabled.
  let release;const delivered=new Promise(resolve=>{release=resolve;});
  info.calendarResponseGate=delivered;
  await openCalendar(p);
  const retired=p.locator('#calendarBonusPointsControls,#calendarBonusPointsEnabled,#calendarBonusPointsField,#calendarBonusPoints');
  await expect(retired).toHaveCount(0);
  await click(p,'saveCalendarItemButton');
  await expect.poll(()=>String(info.fixture.calendarItems[0]?.calendarItemId||'').length).toBeGreaterThan(0);
  const saved=info.fixture.calendarItems[0];
  expect(saved.bonusPointsEnabled).not.toBe(true);
  expect(Number(saved.bonusPoints||0)).toBe(0);
  await expect(p.locator('#saveCalendarItemButton')).toBeDisabled();
  release();
  await expect(p.locator('#saveCalendarItemButton')).toBeEnabled();
  const id=saved.calendarItemId;
  await expect(p.locator('#calendarItemId')).toHaveValue(id);
  await p.locator('#calendarEditorModal .editor-modal-close').click();
  await p.locator('[data-admin-calendar-item-id="'+id+'"]').first().click();
  await expect(retired).toHaveCount(0);
  await p.locator('#calendarEditorModal .editor-modal-close').click();
});
test('EVENT_CALENDAR_SYNC — ticket stays in ticket calendar and not member activities; unlink retains source ticket',async({page:p},info)=>{
  await openEvent(p);
  await p.locator('#eventTicketAddToCalendar').check();
  await click(p,'saveEventTicketButton');
  await expect(p.locator('#eventTicketFormMessage')).toContainText('開始日');
  expect(info.fixture.eventTickets).toHaveLength(0);
  await fill(p,'eventTicketStartsOn',today());
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.calendarItems.length).toBe(1);
  const ticketId=await p.locator('#eventTicketId').inputValue();
  const calendarId=info.fixture.calendarItems[0].calendarItemId;
  await p.locator('#eventTicketEditorModal .editor-modal-close').click();
  await click(p,'calendarTab');
  await expect(p.locator('#adminCalendarGrid [data-admin-calendar-item-id="'+calendarId+'"]')).toHaveCount(0);
  await click(p,'eventsTab');
  await p.locator('#eventTicketCalendarTodayButton').click();
  const ticket=p.locator('#eventTicketCalendarGrid [data-ticket-calendar-item-id="'+ticketId+'"]').first();
  await expect(ticket).toBeVisible();
  await ticket.click();
  await expect(p.locator('#eventTicketEditorModal')).toBeVisible();
  await expect(p.locator('#eventTicketId')).toHaveValue(ticketId);
  await expect(p.locator('#calendarEditorModal')).toBeHidden();
  await expect(p.locator('#eventTicketAddToCalendar')).toBeEnabled();
  await p.locator('#eventTicketAddToCalendar').uncheck();
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.calendarItems.length).toBe(0);
  expect(info.fixture.eventTickets.some(row=>row.eventTicketId===ticketId)).toBe(true);
});
test('MEMBER_MESSAGE_SELECTION — preset list selection, grant preview and payload',async({page:p},info)=>{
  // This is still a synthetic in-memory member; exercise the non-test UI branch.
  info.fixture.members[0].isTestAccount=false;info.fixture.messagePresets=[{presetId:'preset-qa',title:'QA preset',message:'QA preview message',status:'active',updatedAt:version}];await p.reload();await click(p,'manageGrantMessagesButton');await select(p,'messagePresetList','preset-qa');await expect(p.locator('#messagePresetBody')).toHaveValue('QA preview message');await click(p,'closeMessagePresetModal');await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();await expect(p.locator('#grantModal')).toBeVisible();await select(p,'grantMessagePreset','preset-qa');await expect(p.locator('#grantMessagePreview')).toContainText('QA preview message');await p.locator('#grantServiceTimeEnabled').check();await fill(p,'grantServiceTimeMinutes','15');await click(p,'saveGrantButton');await expect(p.locator('#grantModal')).toBeHidden();expect(info.fixture.grants[0].messagePresetId).toBe('preset-qa');
});
test('POINT_DRAG — pointer drag sorting, save and readback',async({page:p},info)=>{
  await click(p,'cardsTab');await p.locator('[data-card-sort-item][data-card-id="card-2"]').dragTo(p.locator('[data-card-sort-item][data-card-id="card-1"]'));await expect(p.locator('#saveCardSortButton')).toBeEnabled();await click(p,'saveCardSortButton');await expect.poll(()=>info.fixture.cards[0].cardId).toBe('card-2');
});
test('BOOKING_COPY — copy complete booking details through the UI',async({page:p},info)=>{
  seedBooking(info.fixture);await booking(p,'bookingAdminQueueSubtab');await (await expandGeneralBooking(p)).locator('.booking-received-summary [data-booking-admin-action="copy-booking"]').click();const text=await p.evaluate(()=>navigator.clipboard.readText());expect(text).toContain('日期：');expect(text).toContain('時間：10:00');expect(text).toContain('預約人：QA先生');expect(text).toContain('QA service');
});

for (const width of [390,1280]) test('BOOKING_COMPACT_COPY_'+width+' — copy without opening the sorted booking card',async({page:p},info)=>{
  const isBrowser=typeof p.setViewportSize==='function';
  if(isBrowser)await p.setViewportSize({width,height:844});
  seedBooking(info.fixture);
  const original=info.fixture.bookings[0];
  if(width===390) info.fixture.groups[original.bookingId]={partySize:2,participants:[
    {position:1,gender:'male',technicianName:'QA primary',items:original.items},
    {position:2,gender:'female',technicianName:'QA secondary',items:original.items},
  ]};
  info.fixture.bookings.unshift({...original,bookingId:'booking-later',startTime:'12:00',endTime:'12:30'});
  await booking(p,'bookingAdminQueueSubtab');
  const cards=p.locator('#bookingAdminQueue > details[data-booking-id]');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveAttribute('data-booking-id','booking-1');
  const card=cards.first();
  const summary=card.locator(':scope > summary');
  await expect(summary).toContainText('預約時間：10:00');
  await expect(summary).toContainText('預約人：QA先生');
  await expect(summary).toContainText('電話：');
  await expect(card).not.toHaveAttribute('open','');
  const quick=summary.getByRole('button',{name:/複製.*預約內容/});
  await expect(quick).toBeVisible({timeout:3000});
  if(isBrowser&&width===390){await quick.focus();await quick.press('Enter');}
  else await quick.click();
  await expect(card).not.toHaveAttribute('open','');
  const copied=await p.evaluate(()=>navigator.clipboard.readText());
  expect(copied).toContain('時間：10:00');
  expect(copied).toContain('QA service');
  if(width===390){
    expect(copied).toContain('預約人數：2 位');
    expect(copied).toContain('預約技師：QA secondary');
  }
  await expandGeneralBooking(p);
  const originalCopy=card.locator('.booking-received-summary [data-booking-admin-action="copy-booking"]');
  await expect(originalCopy).toBeVisible();
  await p.evaluate(()=>navigator.clipboard.writeText(''));
  await originalCopy.click();
  expect(await p.evaluate(()=>navigator.clipboard.readText())).toBe(copied);
  await expect(card).toHaveAttribute('open','');
  if(isBrowser)expect(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

for(const [key,action] of [['ADMIN_CALENDAR_CRUD','admin.calendar-items.save'],['ADMIN_FIXED_DRAFT_WEEKLY','admin.fixed-tickets.save']])test('RUNNER_REJECTED_'+key+' — rejected update fails evidence and cleans only owned QA draft',async({page:p},info)=>{
  info.setTimeout(45000);await loadRuntime(p);info.fixture.fault={action,code:'CONFLICT',onCall:2};
  const result=await p.evaluate(async key=>window.qaRuntime.adminDefinitions('full',['member','points','event','calendar','integration','booking']).find(n=>n.key===key).run(),key);
  expect(result.status,JSON.stringify(result)).toBe('failed');expect(result.actual.updated).toBe(false);expect(info.fixture.calendarItems).toHaveLength(0);expect(info.fixture.templates).toHaveLength(0);expect(info.fixture.cards).toHaveLength(2);
});

async function selectSnapshotService(p,id='service-1'){
  const row=p.locator('[data-snapshot-participant="1"] [data-service-id="'+id+'"]');
  const category=p.locator('[data-snapshot-participant="1"] .booking-service-category').filter({has:p.locator('[data-service-id="'+id+'"]')});
  const trigger=category.locator('.service-category-trigger');
  if(typeof p.setViewportSize==='function' && await trigger.isVisible() && await trigger.getAttribute('aria-expanded')==='false')await trigger.click();
  await row.getByRole('button',{name:/增加/}).click();
  await expect(row.locator('[data-service-check]')).toBeChecked();
}
async function seedAccessible(p,s){const r={receiptId:'receipt-qa',memberId:'member-1',memberName:'QA Member',memberCode:'TEST1',status:'awaiting_review',reviewStatus:'pending',createdAt:version,updatedAt:version};s.submissions=[r];s.accessibleRecords=[r];await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('#accessibleAdminQueueList button').click();await expect(p.locator('#accessibleAdminModal')).toBeVisible();}
test('BOOKING_ACCESSIBLE_BENEFITS — owned tickets, concrete services, shared point budget and review payload',async({page:p},info)=>{
  info.fixture.benefitCatalog={pointTicketMaxPerRedemption:0,eventTicketMaxPerDay:1,items:[{kind:'points',selectionId:'p1',id:'p1',selectable:true,title:'QA points A',cardId:'card-1',pointCost:3,pointBalance:5,requiredServiceIds:['service-1']},{kind:'points',selectionId:'p2',id:'p2',selectable:true,title:'QA points B',cardId:'card-1',pointCost:3,pointBalance:5},{kind:'event',selectionId:'e1',id:'e1',selectable:true,title:'QA owned event'},{kind:'event',selectionId:'',id:'offer',selectable:true,title:'QA unclaimed'}]};
  await seedAccessible(p,info.fixture);await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');await selectSnapshotService(p);await p.locator('[data-benefit-check][data-selection-id="p1"]').check();await expect(p.locator('[data-benefit-check][data-selection-id="p2"]')).toBeDisabled();await p.locator('[data-benefit-check][data-selection-id="p1"]').uncheck();await expect(p.locator('[data-benefit-check][data-selection-id="p2"]')).toBeEnabled();await p.locator('[data-benefit-check][data-selection-id="p2"]').check();await p.locator('[data-benefit-check][data-selection-id="e1"]').check();await expect(p.locator('#accessibleAdminBenefits').filter({hasText:'QA unclaimed'}).locator('input[data-selection-id=""]')).toBeDisabled();await click(p,'accessibleAdminSubmit');await expect(p.locator('#accessibleAdminModal')).toBeHidden();expect(calls(info.fixture,'admin.booking.receipt.register')[0].payload.benefits).toEqual([{kind:'points',id:'p2'},{kind:'event',id:'e1'}]);
});
test('BOOKING_ACCESSIBLE_GROUP — no existing booking link, two people choose distinct technician and services',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:844});
  seedBooking(info.fixture,'completed');seedServiceDisplayOrder(info.fixture);
  await seedAccessible(p,info.fixture);
  await expect(p.locator('#accessibleAdminExisting')).toHaveCount(0);
  await p.getByRole('button',{name:'增加第二位預約人',exact:true}).click();
  const people=p.locator('[data-snapshot-participant]');
  await expect(people).toHaveCount(2);
  await assertServiceDisplayOrder(people.nth(0).locator('.booking-editable-service-list').first());
  await people.nth(0).locator('summary').click();
  await people.nth(0).locator('[data-technician-select]').selectOption('tech-1');
  await people.nth(1).locator('summary').click();
  await people.nth(1).locator('[data-technician-select]').selectOption('tech-2');
  for(const [index,id,minutes] of [[0,'service-1','60'],[1,'service-2','90']]){
    const person=people.nth(index), row=person.locator('[data-service-id="'+id+'"]');
    await person.locator('summary').click();
    const group=person.locator('.booking-service-category').filter({has:p.locator('[data-service-id="'+id+'"]')});
    await expect(group.locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
    if(typeof p.setViewportSize==='function')await group.locator('.service-category-trigger').click();
    await row.getByRole('button',{name:/增加/}).click();
    await expect(person.locator('[data-editable-selected] [data-service-id="'+id+'"] [data-service-check]')).toBeChecked();
    await row.locator('[data-minutes]').fill(minutes);
  }
  await people.nth(0).locator('summary').click();await people.nth(0).locator('[data-member-note]').fill('A note');
  await people.nth(1).locator('summary').click();await people.nth(1).locator('[data-member-note]').fill('B note');
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  await click(p,'accessibleAdminSubmit');
  await expect(p.locator('#accessibleAdminModal')).toBeHidden();
  const writes=calls(info.fixture,'admin.booking.receipt.register');
  expect(writes).toHaveLength(1);
  expect(Object.hasOwn(writes[0].payload,'bookingId')).toBe(false);
  expect(writes[0].payload.participants).toEqual([
    {technicianId:'tech-1',memberNote:'A note',items:[{serviceId:'service-1',minutes:60,quantity:1}]},
    {technicianId:'tech-2',memberNote:'B note',items:[{serviceId:'service-2',minutes:90,quantity:1}]},
  ]);
  await expect(p.locator('#accessibleAdminQueueList')).toContainText('150 分鐘');
  expect(calls(info.fixture,'admin.booking.receipt.options').every(c=>!c.payload.bookingId)).toBe(true);
});

// Fourth-round acceptance regressions against the real review modal.
test('BOOKING_ACCESSIBLE_ROUND4_ADD — add and remove a participant without a count dropdown or losing prior inputs',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});
  await seedAccessible(p,info.fixture);await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  await selectSnapshotService(p);const first=p.locator('[data-snapshot-participant="1"]');
  await first.locator('[data-service-id="service-1"] [data-minutes]').fill('60');
  await expect(p.locator('#accessibleAdminPartySize')).not.toBeVisible();
  const add=p.getByRole('button',{name:'增加第二位預約人',exact:true});
  await expect(add).toBeVisible();await add.click();
  await expect(p.locator('[data-snapshot-participant]')).toHaveCount(2);
  const second=p.locator('[data-snapshot-participant="2"]');
  await expect(second).toHaveAttribute('open','');
  await p.getByRole('button',{name:'移除第二位預約人',exact:true}).click();
  await expect(p.locator('[data-snapshot-participant]')).toHaveCount(1);
  await expect(first.locator('[data-service-id="service-1"] [data-minutes]')).toHaveValue('60');
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
});
test('BOOKING_ACCESSIBLE_ROUND4_COLORS — mobile category triggers retain distinct colors in both themes',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});seedServiceDisplayOrder(info.fixture);
  await seedAccessible(p,info.fixture);
  const triggers=p.locator('[data-snapshot-participant="1"] .service-category-trigger');
  expect(await triggers.count()).toBeGreaterThan(1);
  for(const theme of ['light','dark']){
    await p.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    // The DOM replay verifies the actual category slot attributes; the real
    // browser still verifies painted colors in both themes at mobile width.
    const colors=await p.evaluate(real=>[...document.querySelectorAll('[data-snapshot-participant="1"] .service-category-trigger')].map(el=>real?getComputedStyle(el).backgroundColor:el.closest('[data-service-type-color]')?.dataset.serviceTypeColor),typeof p.setViewportSize==='function');
    expect(new Set(colors).size).toBeGreaterThan(1);
  }
});
test('BOOKING_ACCESSIBLE_ROUND4_REQUIRED — scroll returns to unfinished service before reaching the bottom',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});await seedAccessible(p,info.fixture);
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  const services=p.locator('[data-snapshot-participant="1"] .accessible-admin-service-list');
  const scroll=p.locator('#accessibleAdminModal .accessible-admin-review-layout');
  const realBrowser=typeof p.setViewportSize==='function';
  if(realBrowser){
    await services.scrollIntoViewIfNeeded();
    const bounds=await scroll.boundingBox();await p.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    await p.mouse.wheel(0,900);
  }else{
    // DOM replay has no native scroll geometry. Exercise the same actual
    // required-field notice/reveal on an explicit next/submit operation.
    await p.locator('#accessibleAdminSubmit').click();
  }
  const notice=scroll.locator('.booking-required-scroll-notice');
  await expect(notice).toBeVisible();await expect(notice).toContainText(/服務/);
  await expect(services).toHaveAttribute('class',/booking-required-field-outline/);
  if(realBrowser)expect(await scroll.evaluate(el=>el.scrollTop < el.scrollHeight-el.clientHeight-5)).toBe(true);
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
});

test('BOOKING_ACCESSIBLE_ROUND4_SUBMIT — reveals first missing participant service without a write',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});await seedAccessible(p,info.fixture);
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  // Adding a guest is allowed before filling the earlier guest. Submitting
  // must reveal the earlier missing service rather than hide it in a card.
  await p.getByRole('button',{name:'增加第二位預約人',exact:true}).click();
  const first=p.locator('[data-snapshot-participant="1"]');
  await expect(first).not.toHaveAttribute('open','');
  await p.locator('#accessibleAdminSubmit').click();
  await expect(first).toHaveAttribute('open','');
  await expect(first.locator('.booking-required-scroll-notice')).toContainText('第 1 位預約人');
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
});
test('BOOKING_ACCESSIBLE_ROUND4_INVALID — hidden invalid minutes reveal the right person and date/time controls remain native',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});await seedAccessible(p,info.fixture);
  await expect(p.locator('#accessibleAdminDate')).toHaveAttribute('type','date');
  await expect(p.locator('#accessibleAdminTime')).toHaveAttribute('type','time');
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  await selectSnapshotService(p);
  const first=p.locator('[data-snapshot-participant="1"]');
  await first.locator('[data-service-id="service-1"] [data-minutes]').fill('');
  await p.getByRole('button',{name:'增加第二位預約人',exact:true}).click();
  await expect(first).not.toHaveAttribute('open','');
  await p.locator('#accessibleAdminSubmit').click();
  await expect(first).toHaveAttribute('open','');
  await expect(first.locator('.booking-required-scroll-notice')).toContainText('分鐘');
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
  await first.locator('[data-service-id="service-1"] [data-minutes]').fill('60');
  await expect(first.locator('.booking-required-scroll-notice')).toHaveCount(0);
});
async function prepareAccessibleReview(p,s){
  await seedAccessible(p,s);await expect(p.locator('#accessibleAdminImage')).toHaveAttribute('src','https://fixture.supabase.co/storage/v1/object/sign/booking-receipts/qa.svg?token=fixture');
  await selectSnapshotService(p);await p.locator('[data-snapshot-participant="1"] [data-service-id="service-1"] [data-minutes]').fill('60');
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');await fill(p,'accessibleAdminNote','QA review retained');
}
for(const code of ['BOOKING_CONFLICT','ADMIN_REQUIRED','API_RESPONSE_UNCERTAIN'])test('BOOKING_ACCESSIBLE_FAILURE_'+code+' — rejected review preserves receipt and form without a settlement',async({page:p},info)=>{
  await prepareAccessibleReview(p,info.fixture);info.fixture.fault={action:'admin.booking.receipt.register',code,message:'QA '+code};
  await click(p,'accessibleAdminSubmit');await expect(p.locator('#accessibleAdminMessage')).toContainText(code==='API_RESPONSE_UNCERTAIN'?'同一張收據':'QA '+code);
  await expect(p.locator('#accessibleAdminModal')).toBeVisible();await expect(p.locator('#accessibleAdminSubmit')).toBeEnabled();
  await expect(p.locator('#accessibleAdminNote')).toHaveValue('QA review retained');expect(info.fixture.settlements).toHaveLength(0);expect(info.fixture.submissions).toHaveLength(1);
  await click(p,'accessibleAdminSubmit');await expect(p.locator('#accessibleAdminModal')).toBeHidden();expect(info.fixture.settlements).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.receipt.register')[0].payload).toEqual(calls(info.fixture,'admin.booking.receipt.register')[1].payload);
});
test('BOOKING_ACCESSIBLE_UNCERTAIN_REPLAY — lost response replays same receipt and settles time and points once',async({page:p},info)=>{
  await prepareAccessibleReview(p,info.fixture);info.fixture.fault={action:'admin.booking.receipt.register',code:'API_RESPONSE_UNCERTAIN',afterCommit:true};
  await click(p,'accessibleAdminSubmit');await expect(p.locator('#accessibleAdminMessage')).toContainText('同一張收據');
  expect(info.fixture.settlements).toHaveLength(1);await click(p,'accessibleAdminSubmit');await expect(p.locator('#accessibleAdminModal')).toBeHidden();
  expect(info.fixture.settlements).toEqual([{serviceMinutes:60,rewards:[{points:2}],redemptions:[]}]);expect(info.fixture.accessibleRecords).toHaveLength(1);
  const writes=calls(info.fixture,'admin.booking.receipt.register');expect(writes).toHaveLength(2);expect(writes[0].payload).toEqual(writes[1].payload);
  await expect(p.locator('#accessibleAdminQueueList')).toContainText('60 分鐘');await p.reload();await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');
  await p.locator('[data-accessible-filter="completed"]').click();await expect(p.locator('#accessibleAdminQueueList')).toContainText('60 分鐘');
});
test('BOOKING_ACCESSIBLE_DOUBLE_SUBMIT — form lock rejects parallel submission and keeps modal open until confirmed',async({page:p},info)=>{
  await prepareAccessibleReview(p,info.fixture);let release;const wait=new Promise(resolve=>{release=resolve;});info.fixture.hold={action:'admin.booking.receipt.register',wait};
  try{
    await p.evaluate(()=>{const form=document.getElementById('accessibleAdminForm');form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
    await expect(p.locator('#accessibleAdminSubmit')).toBeDisabled();await expect(p.locator('#accessibleAdminForm')).toHaveAttribute('aria-busy','true');
    await expect.poll(()=>calls(info.fixture,'admin.booking.receipt.register').length).toBe(1);await expect(p.locator('#accessibleAdminClose')).toBeDisabled();await p.evaluate(()=>document.getElementById('accessibleAdminClose').click());await expect(p.locator('#accessibleAdminModal')).toBeVisible();
  }finally{release();}
  await expect(p.locator('#accessibleAdminModal')).toBeHidden();expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(1);expect(info.fixture.settlements).toHaveLength(1);
});

test('BOOKING_ACCESSIBLE_READ_FAILURE — unavailable options prevent review and reopening reloads authoritative data',async({page:p},info)=>{
  info.fixture.fault={action:'admin.booking.receipt.options',code:'DATABASE_ERROR',message:'QA options unavailable'};await seedAccessible(p,info.fixture);
  await expect(p.locator('#accessibleAdminMessage')).toContainText('QA options unavailable');await expect(p.locator('#accessibleAdminSubmit')).toBeDisabled();
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);expect(info.fixture.submissions).toHaveLength(1);
  await click(p,'accessibleAdminClose');await p.locator('#accessibleAdminQueueList button').click();await expect(p.locator('[data-service-check]').first()).toBeEnabled();
  await click(p,'accessibleAdminClose');await expect(p.locator('#accessibleAdminImage')).not.toHaveAttribute('src','https://fixture.supabase.co/storage/v1/object/sign/booking-receipts/qa.svg?token=fixture');
});
test('BOOKING_RELEASED_TICKET — booking and accessible history explain why a held ticket was released',async({page:p},info)=>{
  seedBooking(info.fixture);const benefit={kind:'points',id:'qa-released',title:'QA released coupon',sourceTitle:'QA card',ticketTitle:'QA released coupon',status:'cancelled',cancellationReason:'booking_services_changed'};
  info.fixture.bookings[0].benefits=[benefit];
  info.fixture.accessibleRecords=[{receiptId:'released-receipt',bookingId:'booking-1',status:'bound',reviewStatus:'completed',memberName:'QA Member',memberCode:'TEST1',createdAt:version,completedAt:version,serviceMinutes:30,points:0,services:[],benefits:[benefit]}];
  await booking(p,'bookingAdminQueueSubtab');await expect(p.locator('[data-booking-id="booking-1"]').first()).toContainText('項目變更，已解除綁定');
  await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();await p.locator('#accessibleAdminQueueList button').click();await expect(p.locator('#accessibleAdminRecordModal')).toContainText('項目變更，已解除綁定');
});

for(const kind of ['card','ticket','event','fixed'])test('SETTINGS_COPY_'+kind+' — preview, name, draft and independent source',async({page:p},info)=>{
 if(kind==='card'){await click(p,'cardsTab');await p.locator('#cardListItems .card-list-item-main').first().click();}
 else if(kind==='ticket'){await click(p,'cardsTab');await click(p,'ticketSettingsTab');await p.locator('[data-ticket-template-id]').first().click();}
 else{
  await openEvent(p,kind==='fixed'?'fixed':'coupon');
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>kind==='fixed'?info.fixture.templates.length:info.fixture.eventTickets.length).toBe(1);
  // The fixture records the commit before the browser has finished loading the
  // saved editor. Never test a copy of an unsaved draft as a saved source.
  if(kind==='event'){
    await expect(p.locator('#eventTicketId')).toHaveValue(info.fixture.eventTickets[0].eventTicketId);
    await expect(p.locator('#saveEventTicketButton')).toBeEnabled();
    await expect(p.locator('#eventTicketFormMessage')).toContainText('活動票券已儲存');
  }
 }
 const [table,key,field]=({card:['cards','cardId','cardId'],ticket:['tickets','ticketTemplateId','ticketTemplateId'],event:['eventTickets','eventTicketId','eventTicketId'],fixed:['templates','fixedTicketId','eventTicketTitle']})[kind];
 const source=structuredClone(info.fixture[table][0]);await click(p,'copySettings-'+(kind==='fixed'?'event':kind));await expect(p.locator('#settingsCopyModal')).toBeVisible();await expect(p.locator('#settingsCopyPreview')).toContainText(source.title);
 await fill(p,'settingsCopyName','QA copied '+kind);await click(p,'settingsCopyConfirm');await expect(p.locator('#settingsCopyModal')).toBeHidden();await expect.poll(()=>info.fixture[table].length).toBe(kind==='card'?3:2);
 const copied=info.fixture[table].at(-1);expect(copied.status).toBe('draft');expect(copied[key]).not.toBe(source[key]);expect(info.fixture[table][0]).toEqual(source);
 if(kind==='fixed'){expect(copied.notifyLine).toBe(false);expect(copied.calendarEnabled).toBe(false);}else await expect(p.locator('#'+field)).toHaveValue(copied[key]);
 expect(calls(info.fixture,'admin.settings.copy')).toHaveLength(1);
});
test('TICKET_VISIBILITY — save different display rules on two tickets and persist on reload',async({page:p},info)=>{
  await openEvent(p);
  await select(p,'eventTicketVisibilityPolicy','higher_preview');
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets.length).toBe(1);
  const firstId=info.fixture.eventTickets[0].eventTicketId;
  expect(info.fixture.eventTickets[0].visibilityPolicy).toBe('higher_preview');
  await p.locator('#eventTicketEditorModal .editor-modal-close').click();
  await openEvent(p);
  await expect(p.locator('#eventTicketVisibilityPolicy')).toHaveValue('eligible_only');
  await fill(p,'eventTicketTitle','QA second ticket');
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets.length).toBe(2);
  expect(info.fixture.eventTickets[1].visibilityPolicy).toBe('eligible_only');
  await p.reload();await click(p,'eventsTab');
  const firstTicket=p.locator('#eventTicketListItems [data-event-ticket-id="'+firstId+'"]');
  if(await firstTicket.count()) await firstTicket.click();
  else await p.locator('#eventTicketListItems').getByText('QA event').first().click();
  await expect(p.locator('#eventTicketVisibilityPolicy')).toHaveValue('higher_preview');
  expect(info.fixture.visibilityPolicy).toBe('eligible_only');
});

test('MEMBER_REMOVE — cancelled or mismatched confirmation has no effects; confirmed removal refreshes directory',async({page:p},info)=>{
  await openMember360(p);
  p.removeAllListeners('dialog');p.on('dialog',d=>d.dismiss());
  await p.getByRole('button',{name:'移除會員全部資料'}).click();expect(calls(info.fixture,'admin.member.remove')).toHaveLength(0);
  p.removeAllListeners('dialog');p.on('dialog',d=>d.type()==='prompt'?d.accept('wrong'):d.accept());
  await p.getByRole('button',{name:'移除會員全部資料'}).click();await expect(p.locator('#memberRecordsModalMessage')).toContainText('會員編號不符');expect(calls(info.fixture,'admin.member.remove')).toHaveLength(0);
  const dialogs=[];
  p.removeAllListeners('dialog');p.on('dialog',d=>{
    dialogs.push(d.message());
    return d.type()==='prompt'?d.accept('TEST1'):d.accept();
  });
  await p.getByRole('button',{name:'移除會員全部資料'}).click();await expect(p.locator('#memberRecordsModal')).toBeHidden();
  expect(dialogs).toHaveLength(2);
  for(const message of dialogs)expect(message).toContain('不會撤銷管理員資格');
  expect(calls(info.fixture,'admin.member.remove')).toHaveLength(1);expect(info.fixture.members).toHaveLength(2);
});

async function serviceGrant(p){await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();await select(p,'grantMode','services');await expect(p.locator('#grantServiceList [data-service-grant-id]')).toHaveCount(2);}
test('MEMBER_SERVICE_GRANT — empty selection, quantity, preview invalidation, double-submit and parent return',async({page:p},info)=>{
  await serviceGrant(p);await expect(p.locator('#previewServiceGrantButton')).toHaveCount(0);await expect(p.locator('#grantServicePreview')).toContainText('請選擇服務項目');await expect(p.locator('#saveGrantButton')).toBeDisabled();expect(calls(info.fixture,'admin.service-grants.preview')).toHaveLength(0);
  await p.locator('#grantServiceList [data-service-grant-id]').first().check();await expect(p.locator('#saveGrantButton')).toBeEnabled();
  await p.locator('#grantServiceList input[type=number]').first().fill('2');await p.locator('#grantServiceList input[type=number]').first().evaluate(input=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await expect(p.locator('#grantServicePreview')).toContainText('+60 分鐘');await expect(p.locator('#saveGrantButton')).toBeEnabled();expect(calls(info.fixture,'admin.service-grants.preview')).toHaveLength(2);
  await p.locator('#saveGrantButton').evaluate(button=>{button.click();button.click();});await expect(p.locator('#grantModal')).toBeHidden();await expect(p.locator('#memberRecordsModal')).toBeVisible();
  expect(calls(info.fixture,'admin.service-grants.add')).toHaveLength(1);expect(info.fixture.members[0].serviceMinutesTotal).toBe(60);expect(info.fixture.grants[0].items[0].quantity).toBe(2);
  expect(info.fixture.grants[0].points).toBe(undefined);expect(info.fixture.grants[0].serviceTime).toBe(undefined);expect(info.fixture.grants[0].messagePresetId).toBe('');
});
for(const width of [390,1280])test('MEMBER_SERVICE_GRANT_CATEGORIES_'+width+' — ordered groups, same-type confirmation and auto preview without automatic issue',async({page:p},info)=>{
 if(typeof p.setViewportSize==='function')await p.setViewportSize({width,height:844});
 info.fixture.serviceTypes=[{id:'type-body',name:'Body',sortOrder:9},{id:'type-foot',name:'Foot',sortOrder:1}];
 info.fixture.services.push({...info.fixture.services[0],serviceId:'foot-high',serviceType:'Foot',title:'高價足底',priceAmount:1200},
  {...info.fixture.services[0],serviceId:'foot-low',serviceType:'Foot',title:'低價足底服務項目長名稱測試',priceAmount:800},
  {...info.fixture.services[0],serviceId:'unclassified',serviceType:null,title:'合法未分類'},
  {...info.fixture.services[0],serviceId:'inactive',serviceType:'Foot',title:'不可選停用服務',isActive:false});
 await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();await select(p,'grantMode','services');
 const list=p.locator('#grantServiceList');await expect(list.locator('[data-grant-service-category]')).toHaveCount(3);
 expect(Array.from(await list.evaluate(el=>Array.from(el.querySelectorAll('[data-grant-service-category]')).map(row=>row.dataset.grantServiceCategory)))).toEqual(['Foot','Body','未分類']);
 expect(Array.from(await list.evaluate(el=>Array.from(el.querySelectorAll('[data-service-grant-id]')).map(row=>row.dataset.serviceGrantId)))).toEqual(['foot-low','foot-high','service-1','service-2','unclassified']);
 await expect(p.locator('#previewServiceGrantButton')).toHaveCount(0);
 const low=list.locator('[data-service-grant-id=foot-low]'),high=list.locator('[data-service-grant-id=foot-high]');
 await low.check();await expect(p.locator('#saveGrantButton')).toBeEnabled();
 const category=list.locator('[data-grant-service-category=Foot]');await category.locator('summary').click();
 await expect(low).toBeHidden();await category.locator('summary').click();await expect(low).toBeChecked();
 expect(calls(info.fixture,'admin.service-grants.preview')).toHaveLength(1);
 // Use click (rather than check) so the intentional cancellation can restore unchecked state.
 let message='';p.removeAllListeners('dialog');p.on('dialog',d=>{message=d.message();return d.dismiss();});await high.click();
 expect(message).toContain('相同類型「Foot」');await expect(high).not.toBeChecked();expect(calls(info.fixture,'admin.service-grants.preview')).toHaveLength(1);
 p.removeAllListeners('dialog');p.on('dialog',d=>d.accept());await high.check();
 await expect(p.locator('#grantServicePreview')).toContainText('+60 分鐘');await expect(p.locator('#saveGrantButton')).toBeEnabled();
 await low.uncheck();await expect(p.locator('#grantServicePreview')).toContainText('+30 分鐘');
 expect(calls(info.fixture,'admin.service-grants.add')).toHaveLength(0);
 if(typeof p.screenshot==='function')expect(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await click(p,'saveGrantButton');await expect(p.locator('#grantModal')).toBeHidden();expect(calls(info.fixture,'admin.service-grants.add')).toHaveLength(1);
});
test('MEMBER_SERVICE_GRANT_STALE — server conflict invalidates preview and leaves balance unchanged',async({page:p},info)=>{
  await serviceGrant(p);await p.locator('#grantServiceList [data-service-grant-id]').first().check();await expect(p.locator('#saveGrantButton')).toBeEnabled();
  info.fixture.fault={action:'admin.service-grants.add',code:'SERVICE_GRANT_PREVIEW_STALE'};await click(p,'saveGrantButton');await expect(p.locator('#grantFormMessage')).toBeVisible();await expect(p.locator('#saveGrantButton')).toBeDisabled();expect(info.fixture.grants).toHaveLength(0);expect(info.fixture.members[0].serviceMinutesTotal).toBe(0);
  await p.locator('#grantServiceList [data-service-grant-id]').first().uncheck();await expect(p.locator('#saveGrantButton')).toBeDisabled();await p.locator('#grantServiceList [data-service-grant-id]').first().check();await expect(p.locator('#saveGrantButton')).toBeEnabled();await click(p,'saveGrantButton');await expect(p.locator('#grantModal')).toBeHidden();expect(info.fixture.grants).toHaveLength(1);
});
test('MEMBER_SERVICE_GRANT_RETRY — uncertain commit locks writes until refresh and readback shows one credit',async({page:p},info)=>{
  await serviceGrant(p);await p.locator('#grantServiceList [data-service-grant-id]').first().check();await expect(p.locator('#saveGrantButton')).toBeEnabled();
  info.fixture.fault={action:'admin.service-grants.add',afterCommit:true,code:'API_RESPONSE_UNCERTAIN'};await click(p,'saveGrantButton');await expect(p.locator('#grantFormMessage')).toBeVisible();expect(info.fixture.grants).toHaveLength(1);
  await expect(p.locator('#saveGrantButton')).toBeDisabled();await p.locator('#saveGrantButton').evaluate(button=>button.click());expect(calls(info.fixture,'admin.service-grants.add')).toHaveLength(1);
  await p.reload();await serviceGrant(p);await p.locator('#grantServiceList [data-service-grant-id]').first().check();await expect(p.locator('#saveGrantButton')).toBeEnabled();
  expect(info.fixture.grants).toHaveLength(1);expect(info.fixture.members[0].serviceMinutesTotal).toBe(30);expect(calls(info.fixture,'admin.service-grants.add')).toHaveLength(1);
});
test('MEMBER_SERVICE_GRANT_CATALOG_FAILURE — empty/error catalog blocks submit and manual mode recovers',async({page:p},info)=>{
  info.fixture.fault={action:'admin.service-grants.catalog',code:'CATALOG_UNAVAILABLE'};await openMember360(p);await p.getByRole('button',{name:'＋ 發放'}).click();await select(p,'grantMode','services');await expect(p.locator('#grantServiceStatus')).toContainText('QA rejected write');await expect(p.locator('#saveGrantButton')).toBeDisabled();
  await select(p,'grantMode','manual');await expect(p.locator('#grantServiceFields')).toBeHidden();await select(p,'grantMode','services');await expect(p.locator('#grantServiceList [data-service-grant-id]')).toHaveCount(2);expect(info.fixture.grants).toHaveLength(0);
});

for(const width of [320,390])test('BOOKING_COMPLETED_CORRECTION'+(width===320?'_320':'')+' — preview, reason, confirmation and persisted item readback',async({page:p},info)=>{
 await p.setViewportSize?.({width,height:844});
 seedBooking(info.fixture,'completed');info.fixture.bookings[0].qaFriendRate=20;
 info.fixture.services[0].title='非常長的合成服務名稱以確認窄螢幕正常換行及分鐘欄位';seedServiceDisplayOrder(info.fixture);
 let confirmText='';p.removeAllListeners('dialog');p.on('dialog',d=>{confirmText=d.message();return d.accept();});
 await booking(p,'bookingAdminQueueSubtab');await p.locator('[data-booking-filter="completed"]').click();
 await (await expandGeneralBooking(p)).getByRole('button',{name:'更正已完成訂單'}).click();
 const modal=p.locator('#bookingAdminCrudModal');
 await assertServiceDisplayOrder(modal.locator('.booking-editable-service-list').first());
 const selected=modal.locator('[data-editable-selected]');
 await expect(selected.locator('[data-correction-service="service-1"]')).toBeChecked();
 await expect(selected.getByRole('button',{name:/移除/})).toBeVisible();
 if(typeof p.setViewportSize==='function')expect(await selected.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await selected.locator('[data-correction-minutes]').fill('90');await p.locator('[data-correction-reason]').fill('QA actual service minutes');
 await p.locator('#bookingAdminCrudModal button[type="submit"]').click();await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
 expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(1);expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(1);
 expect(calls(info.fixture,'admin.booking.completed.correct')[0].payload.reason).toBe('QA actual service minutes');expect(calls(info.fixture,'admin.booking.completed.correct')[0].payload.expectedPreview.serviceMinutesDelta).toBe(60);
 expect(confirmText).toContain('回饋好友時數：+12 分鐘');
 expect(info.fixture.bookings[0].items[0].unitDurationMinutes).toBe(90);expect(info.fixture.bookings[0].status).toBe('completed');
 if(typeof p.screenshot==='function')await info.attach('completed-correction',{body:await p.screenshot({fullPage:true}),contentType:'image/png'});
});
for(const width of [390,1280])test('BOOKING_CANCELLATION_COPY_'+width+' — actual cancelled history copy and overnight label do not mutate bookings',async({page:p},info)=>{
 if(typeof p.setViewportSize==='function')await p.setViewportSize({width,height:844});seedBooking(info.fixture,'cancelled');Object.assign(info.fixture.bookings[0],{bookingDate:'2026-12-31',startTime:'23:30',endTime:'00:00',startAt:'2026-12-31T23:30:00',endAt:'2027-01-01T00:00:00',cancelledAt:version,cancellationReviewedAt:version});
 await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingCancelledFilter');
 const card=p.locator('#bookingCancellationReviewList details.booking-general-collapsible');
 await expect(card).toHaveCount(1);await expect(card).not.toHaveAttribute('open','');
 const compact=card.locator('summary.booking-general-compact-summary');
 await expect(compact).toContainText('日期：2026-12-31');await expect(compact).toContainText('預約人：QA先生');await expect(compact).toContainText('預約項目：QA service');
 await compact.locator('.booking-compact-copy-button').click();await expect(card).not.toHaveAttribute('open','');
 await compact.click();await expect(card).toHaveAttribute('open','');await expect(card.locator('.booking-received-summary')).toBeVisible();
 await card.locator('.booking-received-summary .booking-copy-button').click();
 await compact.click();await expect(card).not.toHaveAttribute('open','');
 const text=await p.evaluate(()=>navigator.clipboard.readText());expect(text).toContain('日期：2026-12-31');expect(text).toContain('時間：23:30');expect(text).not.toContain('00:00');expect(text).toContain('預約人：QA先生');expect(text).toContain('QA service');
 expect(calls(info.fixture,'admin.approve')).toHaveLength(0);expect(calls(info.fixture,'admin.reject')).toHaveLength(0);expect(info.fixture.bookings[0].status).toBe('cancelled');
 if(typeof p.screenshot==='function')await info.attach('cancel-copy-layout',{body:await p.screenshot({fullPage:true}),contentType:'image/png'});
});

for(const width of [390,1280])test('AC-439-CANCEL-TIME_'+width+' — cancelled cards show verified Taipei time, newest first with missing last',async({page:p},info)=>{
 await p.setViewportSize?.({width,height:844});
 seedBooking(info.fixture,'cancelled');const original=info.fixture.bookings[0];
 const row=(id,bookingDate,cancelledAt,updatedAt='2026-12-25T00:00:00Z')=>({...original,bookingId:id,bookingDate,cancelledAt,updatedAt});
 info.fixture.bookings=[
  row('cancel-a','2026-12-30','2026-12-24T11:00:00Z'),
  row('cancel-b','2026-12-27','2026-12-24T12:00:00Z'),
  row('cancel-c','2026-12-27','2026-12-24T12:00:00Z'),
  row('cancel-unknown','2026-12-31',null,'2026-12-26T23:59:00Z'),
  row('cancel-invalid','2026-12-29','not-a-time','2026-12-26T23:58:00Z'),
  {...original,bookingId:'confirmed-other',status:'confirmed'},
 ];
 await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingCancelledFilter');
 const list=p.locator('#bookingCancellationReviewList'),cards=list.locator('details[data-booking-id]');
 const order=async()=>Array.from(await p.evaluate(()=>Array.from(document.querySelectorAll('#bookingCancellationReviewList details[data-booking-id]'),row=>row.dataset.bookingId)));
 await expect(cards).toHaveCount(5);
 await expect.poll(order).toEqual(['cancel-c','cancel-b','cancel-a','cancel-unknown','cancel-invalid']);
 for(const [id,stamp] of [['cancel-c','2026/12/24 20:00'],['cancel-b','2026/12/24 20:00'],['cancel-a','2026/12/24 19:00']]){
  const card=list.locator('[data-booking-id="'+id+'"]');
  await expect(card).not.toHaveAttribute('open','');
  await expect(card.locator('summary')).toContainText('取消時間：'+stamp);
 }
 for(const id of ['cancel-unknown','cancel-invalid'])await expect(list.locator('[data-booking-id="'+id+'"] summary')).not.toContainText('取消時間：');
 await expect(list.locator('[data-booking-id="confirmed-other"]')).toHaveCount(0);
 await expect.poll(()=>calls(info.fixture,'admin.booking.bootstrap').some(c=>c.payload.historyView==='cancelled')).toBe(true);
 info.fixture.bookings.push(row('cancel-new','2026-12-26','2026-12-24T13:00:00Z'));
 await p.evaluate(()=>window.dispatchEvent(new CustomEvent('member-system:realtime-invalidation',{detail:{clientType:'admin',scope:'admin',eventType:'booking.cancelled'}})));
 await expect.poll(order).toEqual(['cancel-new','cancel-c','cancel-b','cancel-a','cancel-unknown','cancel-invalid']);
 await expect(list.locator('[data-booking-id="cancel-new"] summary')).toContainText('取消時間：2026/12/24 21:00');
 expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
});

test('AUDIT_QUERY_REMOVED — standalone audit tab is absent; member history stays usable',async({page:p},info)=>{
 await expect(p.locator('#operationAuditTab')).toHaveCount(0);
 await expect(p.locator('#operationAuditPanel')).toHaveCount(0);
 await expect(p.locator('#memberUsageTab')).toHaveCount(1);
 await click(p,'memberUsageTab');
 await expect(p.locator('#memberUsagePanel')).toBeVisible();
 expect(calls(info.fixture,'admin.audit.query')).toHaveLength(0);
});

for(const width of [390,1280])test('BOOKING_NO_SHOW_'+width+' — explicit confirmation, no debit and pending count readback',async({page:p},info)=>{
 if(typeof p.setViewportSize==='function')await p.setViewportSize({width,height:900});seedBooking(info.fixture);
 info.fixture.bookings[0].startAt='2000-01-01T10:00:00+08:00';info.fixture.bookings[0].endAt='2000-01-01T10:30:00+08:00';
 await booking(p,'bookingAdminQueueSubtab');const row=await expandGeneralBooking(p);
 await row.getByRole('button',{name:'爽約',exact:true}).click();await expect(p.locator('#bookingAdminCrudModal')).toContainText('不核銷票券、不扣點');
 await expect(p.locator('#bookingAdminCrudModal button[type="submit"]')).toBeDisabled();
 await p.locator('#bookingAdminCrudModal form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
 await p.locator('#bookingAdminCrudModal input[type="checkbox"]').check();await p.locator('#bookingAdminCrudModal button[type="submit"]').click();
 await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();expect(info.fixture.bookings[0].status).toBe('no_show');expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(1);
 expect(calls(info.fixture,'admin.booking.status.complete')).toHaveLength(0);await expect(p.locator('#bookingAdminPendingCount')).toHaveText('0');
 await p.locator('[data-booking-filter="all"]').click();await expect(p.locator('#bookingAdminQueue')).toContainText('爽約');
});


for(const width of [390,1280])test('BOOKING_CONFIRMED_NO_SHOW_'+width+' — confirmed booking keeps no-show action and audit-safe transition',async({page:p},info)=>{
 if(typeof p.setViewportSize==='function')await p.setViewportSize({width,height:900});
 seedBooking(info.fixture,'confirmed');
 info.fixture.bookings[0].startAt='2000-01-01T10:00:00+08:00';
 info.fixture.bookings[0].endAt='2000-01-01T10:30:00+08:00';
 await booking(p,'bookingAdminQueueSubtab');
 await p.locator('[data-booking-filter="confirmed"]').click();
 const row=await expandGeneralBooking(p);
 const action=row.getByRole('button',{name:'爽約',exact:true});
 await expect(action).toBeEnabled();
 await action.click();
 await expect(p.locator('#bookingAdminCrudModal')).toContainText('不核銷票券、不扣點');
 await expect(p.locator('#bookingAdminCrudModal')).not.toContainText('仍待確認');
 await p.locator('#bookingAdminCrudModal input[type="checkbox"]').check();
 await p.locator('#bookingAdminCrudModal button[type="submit"]').click();
 await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
 expect(info.fixture.bookings[0].status).toBe('no_show');
 expect(calls(info.fixture,'admin.booking.status.update').at(-1).payload.status).toBe('no_show');
 expect(calls(info.fixture,'admin.booking.status.complete')).toHaveLength(0);
 await expect(p.locator('#bookingAdminConfirmedCount')).toHaveText('0');
 await p.locator('[data-booking-filter="all"]').click();
 await expect(p.locator('#bookingAdminQueue')).toContainText('爽約');
});

test('EVENT_PARTY_RULE_MODES — minimum and exact booking counts persist and invalid count cannot save',async({page:p},info)=>{
  await openEvent(p);
  await expect(p.locator('#eventTicketBookingPartySize')).toBeHidden();
  await select(p,'eventTicketBookingPartyMode','exact');
  await expect(p.locator('#eventTicketBookingPartySize')).toBeVisible();
  await fill(p,'eventTicketBookingPartySize','0');
  await click(p,'saveEventTicketButton');
  await expect(p.locator('#eventTicketFormMessage')).toContainText('1–20');
  expect(calls(info.fixture,'admin.event-tickets.save')).toHaveLength(0);
  await select(p,'eventTicketBookingPartyMode','minimum');await fill(p,'eventTicketBookingPartySize','2');
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets[0]?.minBookingPartySize).toBe(2);
  expect(info.fixture.eventTickets[0]?.maxBookingPartySize).toBe(0);
  await expect(p.locator('#eventTicketBookingPartyMode')).toHaveValue('minimum');
  await select(p,'eventTicketBookingPartyMode','exact');await fill(p,'eventTicketBookingPartySize','2');
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets[0]?.maxBookingPartySize).toBe(2);
  await expect(p.locator('#eventTicketBookingPartyMode')).toHaveValue('exact');
  await select(p,'eventTicketBookingPartyMode','none');
  await expect(p.locator('#eventTicketBookingPartySize')).toBeHidden();
  await click(p,'saveEventTicketButton');
  await expect.poll(()=>info.fixture.eventTickets[0]?.minBookingPartySize).toBe(0);
  expect(info.fixture.eventTickets[0]?.maxBookingPartySize).toBe(0);
});
test('CALENDAR_PARTY_RULE_MODES — member activities persist minimum, exact, and no party limit',async({page:p},info)=>{
  await openCalendar(p,'event');
  await expect(p.locator('#calendarItemBookingPartySize')).toBeHidden();
  await select(p,'calendarItemBookingPartyMode','minimum');
  await fill(p,'calendarItemBookingPartySize','3');
  await click(p,'saveCalendarItemButton');
  await expect.poll(()=>info.fixture.calendarItems[0]?.minBookingPartySize).toBe(3);
  expect(info.fixture.calendarItems[0]?.maxBookingPartySize).toBe(0);
  await expect(p.locator('#calendarItemBookingPartyMode')).toHaveValue('minimum');
  await select(p,'calendarItemBookingPartyMode','exact');
  await fill(p,'calendarItemBookingPartySize','3');
  await click(p,'saveCalendarItemButton');
  await expect.poll(()=>info.fixture.calendarItems[0]?.maxBookingPartySize).toBe(3);
  await expect(p.locator('#calendarItemBookingPartyMode')).toHaveValue('exact');
  await select(p,'calendarItemBookingPartyMode','none');
  await click(p,'saveCalendarItemButton');
  await expect.poll(()=>info.fixture.calendarItems[0]?.minBookingPartySize).toBe(0);
  expect(info.fixture.calendarItems[0]?.maxBookingPartySize).toBe(0);
});

test('AC-ADMIN-REGISTER-010 — single person can only book the designated primary',async({page:p},info)=>{
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',
    maxPartySize:2,allowMemberOnsiteGeneral:true,
  });
  info.fixture.technicians[0].gender='male';
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  if (typeof p.setViewportSize==='function') await p.setViewportSize({width:375,height:780});
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  await expect(form.locator('[data-phone-participant]')).toHaveCount(1);
  const staff=form.locator('[data-phone-technician]');
  await expect(staff).toHaveValue('tech-1');
  await expect(staff.locator('option[value="tech-2"]')).toHaveCount(0,{timeout:1000});
  await expect(staff.locator('option[value^="$onsite"]')).toHaveCount(0);
  const available=form.locator('.service-picker-fieldset');
  await available.locator('.service-category-trigger').click();
  await available.getByRole('button',{name:'增加 QA second service',exact:true}).click();
  await expect(form.locator('[data-phone-selected-list]')).toContainText('QA second service');
  await form.locator('[data-phone-salutation]').focus();
  await form.locator('[data-phone-salutation]').selectOption('ms');
  await expect(form.locator('[data-phone-selected-list]')).not.toContainText('QA second service',{timeout:1500});
  await expect(form.getByRole('status').filter({hasText:'請重新選擇'})).toBeVisible();
  await expect(form.locator('[data-phone-salutation]')).toBeFocused();
  await expect(available.getByRole('button',{name:'增加 QA service',exact:true})).toBeVisible();
  await expect(available.getByRole('button',{name:'增加 QA second service',exact:true})).toHaveCount(0);
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

for (const multi of [false,true]) test(`AC-ADMIN-REGISTER-${multi?'011':'009'} — removing sole primary reassigns the first guest (${multi?'two remaining':'one remaining'})`,async({page:p},info)=>{
  Object.assign(info.fixture.settings,{
    technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',maxPartySize:multi?3:2,allowMemberOnsiteGeneral:true,
  });
  info.fixture.technicians[0].gender='male';
  info.fixture.technicians[1].gender='female';
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=p.locator('[data-phone-booking-form]');
  const first=form.locator('[data-phone-participant="1"]');
  const staff=first.locator('[data-phone-technician]');
  const available=first.locator('.service-picker-fieldset');
  await available.getByRole('button',{name:'增加 QA service',exact:true}).click();
  await form.getByRole('button',{name:'新增預約人',exact:true}).click();
  await form.locator('[data-phone-salutation]').selectOption('ms');
  await staff.selectOption('tech-2');
  const second=form.locator('[data-phone-participant="2"]');
  await expect(second.locator('[data-phone-technician]')).toBeDisabled();
  await second.locator('[data-phone-focus="gender"]').selectOption('male');
  await second.locator('[data-phone-technician]').selectOption('tech-1');
  if(multi) {
    await second.getByRole('button',{name:'增加 QA service',exact:true}).click();
    await form.getByRole('button',{name:'新增預約人',exact:true}).click();
    const third=form.locator('[data-phone-participant="3"]');
    await third.locator('[data-phone-focus="gender"]').selectOption('male');
    await third.locator('[data-phone-technician]').selectOption('$onsite');
    await third.getByRole('button',{name:'增加 QA service',exact:true}).click();
  }
  await available.getByRole('button',{name:'增加 QA second service',exact:true}).click();
  await first.getByRole('button',{name:/仍要加入|確認加入/}).click();
  await expect(first.locator('[data-phone-selected-list]')).toContainText('QA second service');
  await second.getByRole('button',{name:'移除第 2 位預約人',exact:true}).click();
  await expect(staff).toHaveValue('tech-1');
  await expect(first.getByRole('status').filter({hasText:'已改為活動專屬技師'})).toBeVisible({timeout:1500});
  await expect(first.locator('[data-phone-selected-list]')).not.toContainText('QA second service');
  await expect(first.locator('[data-phone-selected-list]')).toContainText('QA service');
  if(!multi) await expect(available.getByRole('button',{name:'增加 QA second service',exact:true})).toHaveCount(0);
  await expect(form.locator('button[type="submit"]')).toBeDisabled();
  expect(calls(info.fixture,'admin.booking.phone.create')).toHaveLength(0);
});

for(const width of [320,390,768]) test('AC-ADMIN-RECEIPT-LAYOUT-'+width+' — operations and receipt controls stay within their cards',async({page:p},info)=>{
  const real=typeof p.setViewportSize==='function';
  if(real) await p.setViewportSize({width,height:820});
  await seedAccessible(p,info.fixture);
  const time=p.locator('#accessibleAdminTime');
  const date=p.locator('#accessibleAdminDate');
  await expect(time).toHaveAttribute('type','time');
  for(const value of ['', '09:35']){
    await time.fill(value);
    await expect(time).toHaveValue(value);
    if(!real) continue;
    for(const side of ['padding-left','padding-right']) expect.soft(await time.evaluate((node,side)=>getComputedStyle(node).getPropertyValue(side),side)).toBe('0px');
    const bounds=await time.evaluate(node=>{
      const rect=node.getBoundingClientRect(), parent=node.parentElement.getBoundingClientRect();
      const date=document.querySelector('#accessibleAdminDate').getBoundingClientRect();
      return {left:Math.abs(rect.left-parent.left),right:Math.abs(rect.right-parent.right),width:Math.abs(rect.width-date.width)};
    });
    expect.soft(bounds.left).toBeLessThanOrEqual(1);
    expect.soft(bounds.right).toBeLessThanOrEqual(1);
    expect.soft(bounds.width).toBeLessThanOrEqual(1);
  }
  await expect(date).toHaveAttribute('type','date');
  if(real){
    await click(p,'accessibleAdminClose');
    for(const mode of ['bookingAdminAccessibleMode','bookingAdminStandardMode']){
      await click(p,mode);
      const geometry=await p.locator('#bookingAdminQueuePanel').evaluate(card=>{
        const css=getComputedStyle(card), box=card.getBoundingClientRect();
        const end=box.right-parseFloat(css.paddingRight)-parseFloat(css.borderRightWidth);
        return Array.from(card.children).filter(node=>node.getClientRects().length).map(node=>[node.className,node.getBoundingClientRect().right-end]);
      });
      for(const [name,extra] of geometry) expect.soft(extra,name).toBeLessThanOrEqual(1);
    }
  }
});

test('BOOKING_NO_SHOW_RESTORE — ordinary administrator returns corrected booking to confirmed',async({page:p},info)=>{
 seedBooking(info.fixture,'no_show');const saved=info.fixture.bookings[0];
 saved.startAt='2000-01-01T10:00:00+08:00';saved.endAt='2000-01-01T10:30:00+08:00';saved.noShowAt='2000-01-01T11:00:00+08:00';
 await booking(p,'bookingAdminQueueSubtab');await p.locator('[data-booking-filter="no_show"]').click();
 const row=await expandGeneralBooking(p);await row.getByRole('button',{name:'撤銷爽約',exact:true}).click();
 const modal=p.locator('#bookingAdminCrudModal');await expect(modal.locator('textarea[name=reason]')).toHaveCount(0);
 await modal.getByRole('button',{name:'確認撤銷'}).click();await expect(modal).toBeHidden();
 expect(saved.status).toBe('confirmed');expect(calls(info.fixture,'admin.booking.risk.revoke')).toHaveLength(1);
 expect(calls(info.fixture,'admin.booking.risk.revoke')[0].payload.reason).toBe(undefined);
 await expect(p.locator('#bookingAdminQueue')).toContainText('已確認');
 await expect(p.locator('#bookingAdminQueue').getByRole('button',{name:'撤銷爽約'})).toHaveCount(0);
 const restored=await expandGeneralBooking(p);await expect(restored.locator('[data-no-show-id]')).toBeEnabled();await expect(restored.locator('[data-no-show-id] + small')).toHaveCount(0);
 await restored.locator('[data-no-show-id]').click();
 await expect(modal.locator('button[type=submit]')).toBeDisabled();
 await modal.locator('input[type=checkbox]').check();await expect(modal.locator('button[type=submit]')).toBeEnabled();
 await modal.locator('button[type=submit]').click();await expect(modal).toBeHidden();
 expect(saved.status).toBe('no_show');expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(1);
});

test('BOOKING_NO_SHOW_GRACE_LIVE — elapsed appointment prompts manual review without an automatic write',async({page:p},info)=>{
 seedBooking(info.fixture,'confirmed');const b=info.fixture.bookings[0];
 info.fixture.noShowRisk={policy:{enabled:true,grace_minutes:15},events:[],restrictions:[]};
 b.startAt=new Date(Date.now()-15*60000+8000).toISOString();b.endAt=new Date(Date.parse(b.startAt)+30*60000).toISOString();
 await booking(p,'bookingAdminQueueSubtab');await p.locator('[data-booking-filter="confirmed"]').click();
 const row=await expandGeneralBooking(p),action=row.locator('[data-no-show-id]');
 await expect(action).toBeDisabled();await expect(row.locator('[data-no-show-id] + small')).toHaveCount(0);
 await expect(action).toBeEnabled({timeout:12000});
 await expect(row.locator('small').filter({hasText:/^爽約待審核$/})).toHaveCount(0);expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
 expect(b.status).toBe('confirmed');
});

test('BOOKING_LINE_REPLY_MEMBER_NOTICE — retired LINE reply notice is not shown even with stale historical fields',async({page:p},info)=>{
 if(typeof p.setViewportSize==='function')await p.setViewportSize({width:390,height:900});
 seedBooking(info.fixture,'confirmed');
 const original=info.fixture.bookings[0];
 original.lineReplyConfirmed=true;
 original.lineReplyMemberNotices=[{status:'accepted',time:'2026-12-25T09:00:00Z'}];
 info.fixture.bookings.push({...original,bookingId:'booking-manual',lineReplyConfirmed:false,lineReplyMemberNotices:undefined});
 await booking(p,'bookingAdminQueueSubtab');
 await p.locator('[data-booking-filter="confirmed"]').click();
 const row=p.locator('#bookingAdminQueue [data-booking-id="booking-1"]');
 const notice=row.locator(':scope > .booking-line-reply-member-notice');
 await expect(notice).toHaveCount(0);
 await expect(p.locator('#bookingAdminQueue [data-booking-id="booking-manual"] .booking-line-reply-member-notice')).toHaveCount(0);
 await row.locator('summary').click();
 await expect(notice).toHaveCount(0);
 expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await row.locator('summary').click();
 await expect(notice).toHaveCount(0);
 expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
});

// Existing completed-editor path, entered from a bound snapshot instead of
// a standard booking list. Synthetic record only; no new settlement.
test('AC-SNAPSHOT-FIFTH-006 — linked snapshot correction reuses preview and applies one booking adjustment',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:780});
  seedBooking(info.fixture,'completed');
  const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-qa',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version,serviceMinutes:30}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  const record=p.locator('#accessibleAdminQueueList [data-receipt-id="receipt-qa"]');
  await expect(record.getByRole('button',{name:'查看紀錄'})).toBeVisible();
  await record.getByRole('button',{name:'更正已完成訂單'}).click();
  const modal=p.locator('#bookingAdminCrudModal');await expect(modal).toBeVisible();
  await expect(modal.locator('[data-correction-service="service-1"]')).toBeChecked();
  await modal.getByRole('button',{name:'取消',exact:true}).click();await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(0);
  await record.getByRole('button',{name:'更正已完成訂單'}).click();await expect(modal).toBeVisible();
  await modal.locator('[data-editable-selected] [data-correction-minutes]').fill('60');
  await modal.locator('[data-correction-reason]').fill('QA snapshot correction');
  p.removeAllListeners('dialog');p.on('dialog',dialog=>dialog.accept());
  await modal.locator('button[type="submit"]').click();await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.completed.correct')[0].payload.bookingId).toBe(b.bookingId);
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
  expect(info.fixture.bookings).toHaveLength(1);expect(b.status).toBe('completed');
  expect(b.items[0].unitDurationMinutes).toBe(60);
});

for(const [width,height] of [[320,340],[390,780],[844,390]])test(`AC-SNAPSHOT-FIFTH-001-${width}x${height} — close stays reachable after required return`,async({page:p},info)=>{
  if(typeof p.setViewportSize!=='function')return; // Native geometry must be verified by Chromium, not DOM replay.
  await p.setViewportSize({width,height});await seedAccessible(p,info.fixture);
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  const modal=p.locator('#accessibleAdminModal'),scroll=modal.locator('.accessible-admin-review-layout');
  const services=p.locator('[data-snapshot-participant="1"] .accessible-admin-service-list');
  await services.scrollIntoViewIfNeeded();
  const bounds=await scroll.boundingBox();await p.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await p.mouse.wheel(0,900);
  await expect(scroll.locator('.booking-required-scroll-notice')).toBeVisible();
  const close=modal.locator('#accessibleAdminClose');
  expect(await close.evaluate(button=>{const r=button.getBoundingClientRect(),v=window.visualViewport;const x=v?.offsetLeft||0,y=v?.offsetTop||0,w=v?.width||innerWidth,h=v?.height||innerHeight;return r.left>=x&&r.top>=y&&r.right<=x+w+1&&r.bottom<=y+h+1&&button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})).toBe(true);
  await close.click();await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
  expect(calls(info.fixture,'admin.booking.receipt.dismiss')).toHaveLength(0);
});

// Review P2: a live 403, not merely the cached feature flag, closes the
// ordinary manager's snapshot correction; the old form cannot submit again.
for(const denied of ['preview','correct'])test(`AC-SNAPSHOT-FIFTH-P2-DENIED-${denied} — authorization denial closes ordinary snapshot correction`,async({page:p},info)=>{
  seedBooking(info.fixture,'completed');const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-denied',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  await p.locator('[data-receipt-id="receipt-denied"]').getByRole('button',{name:'更正已完成訂單'}).click();
  const modal=p.locator('#bookingAdminCrudModal');await expect(modal).toBeVisible();
  await modal.locator('[data-editable-selected] [data-correction-minutes]').fill('60');await modal.locator('[data-correction-reason]').fill('QA snapshot correction');
  info.fixture.fault={action:'admin.booking.completed.'+denied,code:'ADMIN_REQUIRED',status:403};
  p.removeAllListeners('dialog');p.on('dialog',dialog=>dialog.accept());
  await modal.locator('button[type="submit"]').click();await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(denied==='correct'?1:0);
  expect(b.items[0].unitDurationMinutes).toBe(30);expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
});
for(const back of [false,true])test(`AC-SNAPSHOT-FIFTH-P2-PAGE-${back?'back':'leave'} — leaving booking invalidates delayed ordinary correction`,async({page:p},info)=>{
  seedBooking(info.fixture,'completed');const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-leave',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  let release;const baseline=calls(info.fixture,'admin.booking.group.details').length;
  info.fixture.hold={action:'admin.booking.group.details',wait:new Promise(resolve=>{release=resolve;})};
  await p.locator('[data-receipt-id="receipt-leave"]').getByRole('button',{name:'更正已完成訂單'}).click();
  await expect.poll(()=>calls(info.fixture,'admin.booking.group.details').length).toBe(baseline+1);
  await click(p,'membersTab');if(back)await click(p,'bookingTab');
  release();await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(0);expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(0);
});

test('AC-SNAPSHOT-FIFTH-P2-PAGE-open — unrelated navigation closes an already-open snapshot draft',async({page:p},info)=>{
  seedBooking(info.fixture,'completed');const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-open',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  await p.locator('[data-receipt-id="receipt-open"]').getByRole('button',{name:'更正已完成訂單'}).click();
  const modal=p.locator('#bookingAdminCrudModal');await expect(modal).toBeVisible();
  // Navigation can also be triggered by an external surface command while
  // the modal blocks ordinary pointer navigation.
  await p.evaluate(()=>document.getElementById('membersTab').click());await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(0);expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(0);
});

// A booking subpage is an independent operation scope, even if a user quickly
// returns to the queue. The original pending detail must never reopen.
for(const subtab of ['Settings','Messages'])test(`AC-SNAPSHOT-FIFTH-P2-SUBTAB-${subtab} — leaving booking queue invalidates a delayed correction`,async({page:p},info)=>{
  seedBooking(info.fixture,'completed');const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-subtab',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  let release;const baseline=calls(info.fixture,'admin.booking.group.details').length;
  info.fixture.hold={action:'admin.booking.group.details',wait:new Promise(resolve=>{release=resolve;})};
  await p.locator('[data-receipt-id="receipt-subtab"]').getByRole('button',{name:'更正已完成訂單'}).click();
  await expect.poll(()=>calls(info.fixture,'admin.booking.group.details').length).toBe(baseline+1);
  await click(p,'bookingAdmin'+subtab+'Subtab');await click(p,'bookingAdminQueueSubtab');
  release();await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(0);expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(0);
});

for(const id of ['bookingAdminSettingsSubtab','bookingAdminStandardMode'])test(`AC-SNAPSHOT-FIFTH-P2-NESTED-${id} — leaving the snapshot view closes an open draft`,async({page:p},info)=>{
  seedBooking(info.fixture,'completed');const b=info.fixture.bookings[0];b.bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';b.bookingSource='member';
  info.fixture.groups[b.bookingId]={partySize:1,participants:[{position:1,technicianName:'QA Tech',items:b.items}]};
  info.fixture.accessibleRecords=[{receiptId:'receipt-nested',status:'bound',reviewStatus:'completed',bookingId:b.bookingId,bookingStatus:'completed',bookingUpdatedAt:b.updatedAt,bookingPartySize:1,memberName:'QA Member',updatedAt:version}];
  await booking(p,'bookingAdminQueueSubtab');await click(p,'bookingAdminAccessibleMode');await p.locator('[data-accessible-filter="completed"]').click();
  await p.locator('[data-receipt-id="receipt-nested"]').getByRole('button',{name:'更正已完成訂單'}).click();
  const modal=p.locator('#bookingAdminCrudModal');await expect(modal).toBeVisible();
  await p.evaluate(tab=>document.getElementById(tab).click(),id);await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.completed.preview')).toHaveLength(0);expect(calls(info.fixture,'admin.booking.completed.correct')).toHaveLength(0);
});

test('AC505-064 — activity-exclusive roster accepts multiple active choices and retains selection after save/reload',async({page:p},info)=>{
 await p.setViewportSize?.({width:320,height:740});await booking(p,'bookingAdminTechniciansSubtab');
 const group=p.locator('#bookingAdminActivityExclusiveTechnicians');
 const a=group.locator('input[value="tech-1"]'),b=group.locator('input[value="tech-2"]');
 await expect(a).toBeChecked();await expect(b).not.toBeChecked();
 await b.check();await click(p,'bookingAdminSavePartySizeButton');
 await expect.poll(()=>info.fixture.settings.primaryTechnicianIds).toEqual(['tech-1','tech-2']);
 await click(p,'bookingAdminResourceRefreshButton');await expect(b).toBeChecked();
 await expect(p.locator('.booking-admin-technician-row').filter({hasText:'QA secondary'})).toContainText('活動專屬技師');
 await a.uncheck();await b.uncheck();await click(p,'bookingAdminSavePartySizeButton');
 await expect.poll(()=>info.fixture.settings.primaryTechnicianIds).toEqual([]);
 if(typeof p.setViewportSize==='function')expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('AC505-065 — Member360 all designated technicians locked, individual exemption remains editable',async({page:p},info)=>{
 info.fixture.settings.primaryTechnicianIds=['tech-1','tech-2'];
 info.fixture.members[0].allowedTechnicianIds=['tech-1'];
 await p.setViewportSize?.({width:320,height:740});await openMember360(p);
 await p.getByRole('button',{name:'可預約技師',exact:true}).click();
 const panel=p.getByRole('region',{name:'指定會員可預約技師'});
 const mandatory=panel.locator('form > label').filter({hasText:'必須預約活動專屬技師'}).locator('input');
 const a=panel.locator('fieldset input[value="tech-1"]'),b=panel.locator('fieldset input[value="tech-2"]');
 await expect(mandatory).toBeChecked();await expect(a).toBeChecked();await expect(a).toBeDisabled();
 await expect(b).toBeChecked();await expect(b).toBeDisabled();
 // Opening the panel never widens historical individual access; only explicit save may.
 expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-1']);
 await mandatory.uncheck();await expect(b).toBeEnabled();await b.uncheck();
 await panel.getByRole('button',{name:'儲存',exact:true}).click();await expect(panel.getByRole('status')).toContainText('已儲存');
 expect(info.fixture.members[0].allowedTechnicianIds).toEqual(['tech-1']);expect(info.fixture.members[0].requirePrimaryTechnicianOverride).toBe(false);
});

test('AC505-072 — admin phone exposes all designated choices without forcing the first and accepts any designated participant',async({page:p},info)=>{
 Object.assign(info.fixture.settings,{technicianHoursEnabled:true,requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',
  primaryTechnicianIds:['tech-1','tech-2'],maxPartySize:2,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true});
 info.fixture.technicians[0].gender='male';info.fixture.technicians[1].gender='female';
 info.fixture.technicians.push({technicianId:'tech-3',name:'QA ordinary',sortOrder:2,isActive:true,updatedAt:version,gender:'male'});
 await p.setViewportSize?.({width:375,height:780});await booking(p,'bookingAdminQueueSubtab');
 await click(p,'bookingAdminPhoneCreateButton');const form=p.locator('[data-phone-booking-form]');
 const first=form.locator('[data-phone-participant="1"]'), staff=first.locator('[data-phone-technician]');
 await expect(staff).toBeEnabled();await expect(staff).toHaveValue('');
 await expect(staff.locator('option[value="tech-1"]')).toContainText('活動專屬技師');
 await expect(staff.locator('option[value="tech-2"]')).toContainText('活動專屬技師');
 await expect(staff.locator('option[value="tech-3"]')).toHaveCount(0);
 await staff.selectOption('tech-2');await expect(staff).toHaveValue('tech-2');
 if(p.mouse?.wheel)await first.locator('.service-category-trigger').click();
 await first.locator('button[aria-label="增加 QA service"]').click();
 await form.getByRole('button',{name:'新增預約人',exact:true}).click();
 await staff.selectOption('tech-3');
 const second=form.locator('[data-phone-participant="2"]');
 await second.locator('select[aria-label="第 2 位預約人的性別"]').selectOption('female');
 await second.locator('[data-phone-technician]').selectOption('tech-2');
 if(p.mouse?.wheel)await second.locator('.service-category-trigger').click();
 await second.locator('button[aria-label="增加 QA service"]').click();
 const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
 await form.locator('[data-phone-date]').fill(date);
 const slot=form.locator('button[aria-label="09:00–09:40，可選擇"]');await expect(slot).toBeEnabled();await slot.click();
 await form.getByRole('button',{name:'確認登記',exact:true}).click();await expect(form).toBeHidden();
 expect(calls(info.fixture,'admin.booking.phone.create').at(-1).payload.participants.map(row=>row.technicianId)).toEqual(['tech-3','tech-2']);
});

test('AC505-076 — snapshot manual review requires an explicit choice among multiple designated technicians and accepts C then B',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:844});
  info.fixture.settings.primaryTechnicianIds=['tech-1','tech-2'];
  info.fixture.settings.maxPartySize=2;
  info.fixture.technicians.push({technicianId:'tech-3',name:'QA ordinary C',sortOrder:2,isActive:true,updatedAt:version});
  await seedAccessible(p,info.fixture);
  const people=p.locator('[data-snapshot-participant]');
  const first=people.nth(0).locator('[data-technician-select]');
  await expect(first).toHaveValue('');
  await expect(first.locator('option[value="tech-2"]')).toContainText('活動專屬技師');
  await selectSnapshotService(p);
  await fill(p,'accessibleAdminDate',today());await fill(p,'accessibleAdminTime','10:03');
  await click(p,'accessibleAdminSubmit');
  await expect(p.locator('#accessibleAdminModal')).toBeVisible();
  expect(calls(info.fixture,'admin.booking.receipt.register')).toHaveLength(0);
  await p.getByRole('button',{name:'增加第二位預約人',exact:true}).click();
  await expect(people).toHaveCount(2);
  await people.nth(0).locator('summary').click();
  await first.selectOption('tech-3');
  await people.nth(1).locator('summary').click();
  await people.nth(1).locator('[data-technician-select]').selectOption('tech-2');
  const row=people.nth(1).locator('[data-service-id="service-1"]');
  const trigger=people.nth(1).locator('.booking-service-category').filter({has:p.locator('[data-service-id="service-1"]')}).locator('.service-category-trigger');
  if(typeof p.setViewportSize==='function' && await trigger.isVisible() && await trigger.getAttribute('aria-expanded')==='false')await trigger.click();
  await row.getByRole('button',{name:/增加/}).click();
  await expect(row.locator('[data-service-check]')).toBeChecked();
  await click(p,'accessibleAdminSubmit');
  await expect(p.locator('#accessibleAdminModal')).toBeHidden();
  const writes=calls(info.fixture,'admin.booking.receipt.register');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload.participants).toEqual([
    {technicianId:'tech-3',memberNote:'',items:[{serviceId:'service-1',minutes:30,quantity:1}]},
    {technicianId:'tech-2',memberNote:'',items:[{serviceId:'service-1',minutes:30,quantity:1}]}
  ]);
});


test('AC505-078 — single manual booking retains alternate designation B and allows a compatible designated reassignment',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2']});
  Object.assign(info.fixture.technicians[0],{gender:'male'});Object.assign(info.fixture.technicians[1],{gender:'female'});
  info.fixture.technicians.push({technicianId:'tech-3',name:'QA ordinary C',isActive:true,sortOrder:2,gender:'female'});
  info.fixture.bookings[0].technicianId='tech-2';
  info.fixture.groups['booking-1']={partySize:1,participants:[
    {position:1,gender:'female',technicianId:'tech-2',technicianName:'QA B',items:info.fixture.bookings[0].items},
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  const card=await expandGeneralBooking(p);
  await card.getByRole('button',{name:'修改此位技師'}).click();
  const select=p.locator('[data-participant-technician]');
  await expect(select).toHaveValue('tech-2');
  await expect(select).toBeEnabled();
  await expect(select.locator('option[value="tech-1"]')).toHaveCount(1);
  await expect(select.locator('option[value="tech-3"]')).toHaveCount(0);
  await expect(select.locator('option[value=""]')).toHaveCount(0);
  await select.selectOption('tech-1');
  await p.locator('#bookingAdminCrudModal button[type="submit"]').click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')[0].payload.participants).toEqual([{position:1,technicianId:'tech-1'}]);
});
test('AC505-079 — single alternate B actual compatible female service is not hidden by first designated A',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2']});
  Object.assign(info.fixture.technicians[0],{gender:'male',allowedServiceIds:['service-1']});
  Object.assign(info.fixture.technicians[1],{gender:'female',allowedServiceIds:['service-1','service-2']});
  info.fixture.services[1].femaleRequiresFemaleTechnician=true;
  info.fixture.bookings[0].technicianId='tech-2';
  info.fixture.groups['booking-1']={partySize:1,participants:[
    {position:1,gender:'female',technicianId:'tech-2',technicianName:'QA B',items:[{...info.fixture.bookings[0].items[0],serviceId:'service-2'}]},
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  const card=await expandGeneralBooking(p);
  await card.getByRole('button',{name:'修改此位項目'}).click();
  const modal=p.locator('#bookingAdminCrudModal'),rows=modal.locator('[data-participant-item-rows]');
  await expect(rows.locator('input[value="service-2"]')).toBeChecked();
  await modal.locator('[data-cancel]').click();
  expect(calls(info.fixture,'admin.booking.participants.items.update')).toHaveLength(0);
  await card.getByRole('button',{name:'修改此位技師'}).click();
  const select=modal.locator('[data-participant-technician]');
  await expect(select).toHaveValue('tech-2');
  await expect(select.locator('option[value="tech-1"]')).toHaveCount(0);
  await modal.locator('[data-cancel]').click();
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')).toHaveLength(0);
});
test('AC505-080 — manual group editing permits ordinary C while alternate B remains, but cannot remove last designation',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{requirePrimaryTechnician:true,primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2']});
  info.fixture.technicians.push({technicianId:'tech-3',name:'QA ordinary C',isActive:true,sortOrder:2},{technicianId:'tech-4',name:'QA ordinary D',isActive:true,sortOrder:3});
  info.fixture.bookings[0].technicianId='tech-2';
  info.fixture.groups['booking-1']={partySize:2,participants:[
    {position:1,gender:'male',technicianId:'tech-3',technicianName:'QA C',items:info.fixture.bookings[0].items},
    {position:2,gender:'male',technicianId:'tech-2',technicianName:'QA B',items:info.fixture.bookings[0].items},
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  const card=await expandGeneralBooking(p);
  await card.getByRole('button',{name:'修改此位技師'}).first().click();
  const modal=p.locator('#bookingAdminCrudModal');
  await modal.locator('[data-participant-technician]').selectOption('tech-4');
  await modal.locator('button[type="submit"]').click();
  await expect(modal).toBeHidden();
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')).toHaveLength(1);
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')[0].payload.participants).toEqual([{position:1,technicianId:'tech-4'},{position:2,technicianId:'tech-2'}]);
  await card.getByRole('button',{name:'修改此位技師'}).nth(1).click();
  await modal.locator('[data-participant-technician]').selectOption('tech-3');
  await modal.locator('button[type="submit"]').click();
  await expect(modal.locator('[data-modal-message]')).toContainText('活動專屬技師');
  expect(calls(info.fixture,'admin.booking.participants.technicians.update')).toHaveLength(1);
});

test('AC505-092 — administrator vacation rejection lists only this booking ordinary C, never configured alternate B',async({page:p},info)=>{
  seedBooking(info.fixture,'pending');
  Object.assign(info.fixture.settings,{primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2'],requirePrimaryTechnician:true});
  info.fixture.groups['booking-1']={partySize:2,participants:[
    {position:1,technicianId:'tech-3',technicianName:'QA ordinary C',isPrimaryTechnician:false,items:[]},
    {position:2,technicianId:'tech-2',technicianName:'QA exclusive B',isPrimaryTechnician:false,items:[]}
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  const row=await expandGeneralBooking(p);
  await row.getByRole('button',{name:'不通過'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  await modal.locator('[data-rejection-reason]').selectOption('technician_leave');
  const candidates=modal.locator('[data-admin-vacation-technicians]');
  await expect(candidates.locator('input[value="tech-1"]')).toHaveCount(0);
  await expect(candidates.locator('input[value="tech-2"]')).toHaveCount(0);
  await expect(candidates.locator('input[value="tech-3"]')).toHaveCount(1);
  await candidates.locator('input[value="tech-3"]').check();
  await expect(modal.locator('[data-admin-vacation-preview]')).toContainText('QA ordinary C 技師休假');
  await expect(modal.locator('[data-submit]')).toBeEnabled();
  await modal.locator('[data-submit]').click();
  await expect.poll(()=>info.fixture.bookings[0].status).toBe('rejected');
  expect(calls(info.fixture,'admin.booking.reject-vacation')[0].payload.vacationTechnicianIds).toEqual(['tech-3']);
});

test('AC505-093 — management completion preview labels actual alternate B without labeling ordinary C',async({page:p},info)=>{
  seedBooking(info.fixture,'confirmed');
  Object.assign(info.fixture.settings,{primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2'],requirePrimaryTechnician:true});
  const item={...info.fixture.bookings[0].items[0],unitPriceAmount:300,countsTowardMembership:true};
  info.fixture.groups['booking-1']={partySize:2,totalDurationMinutes:30,normalRewardFriend:{position:2,name:'QA friend',eligible:true},participants:[
    {position:1,technicianId:'tech-3',technicianName:'QA ordinary C',isPrimaryTechnician:false,items:[item]},
    {position:2,technicianId:'tech-2',technicianName:'QA exclusive B',friendName:'QA friend',isPrimaryTechnician:false,items:[item]}
  ]};
  await booking(p,'bookingAdminQueueSubtab');
  await p.locator('[data-booking-filter="confirmed"]').click();
  const row=await expandGeneralBooking(p);
  await row.getByRole('button',{name:'確認服務完成'}).click();
  const modal=p.locator('#bookingAdminCrudModal');
  const person=modal.locator('.booking-completion-preview-person');
  await expect(person).toHaveCount(2);
  await expect(person.nth(0).locator('.booking-completion-preview-primary')).toHaveCount(0);
  await expect(person.nth(1).locator('.booking-completion-preview-primary')).toHaveText('活動專屬技師');
  await expect(modal).toContainText('QA friend');
  await expect(modal).toContainText('此處僅顯示一位已辨識的同行獎勵對象');
  expect(calls(info.fixture,'admin.booking.status.update')).toHaveLength(0);
});

for(const width of [320,390,768,1280])test('BOOKING_RECORD_TONE_'+width+' — AC456-TONE merchant booking records retain separate status colors in the same queue',async({page:p},info)=>{
 seedBooking(info.fixture);
 const item=info.fixture.bookings[0];
 info.fixture.bookings=['confirmed','pending','no_show'].map((status,i)=>({...item,bookingId:'tone-'+status,
  startTime:['09:00','10:00','11:00'][i],status}));
 await booking(p,'bookingAdminQueueSubtab');
 await p.locator('[data-booking-filter="all"]').click();
 const row=status=>p.locator('#bookingAdminQueue [data-booking-id="tone-'+status+'"]');
 await expect(row('confirmed')).toBeVisible();
 await expect(row('confirmed')).not.toHaveAttribute('data-booking-tone',/.+/);
 for(const status of ['pending','no_show']){
  await expect(row(status)).toHaveAttribute('data-booking-tone',status);
  await expect(row(status).locator('summary .booking-queue-tone-label')).toHaveText(status==='pending'?'待確認':'爽約');
 }
 // The companion DOM runner exercises the same rendering without a layout engine.
 if(typeof p.setViewportSize==='function'){
  const {checkTone,setTheme}=require('./booking-tone.cjs');
  await p.setViewportSize({width,height:900});
  for(const theme of ['light','dark']){
   await setTheme(p,theme);
   for(const status of ['pending','no_show']){
    const card=row(status);
    const label='summary .booking-queue-tone-label';
    await checkTone(card,status,label,theme,width);
    await card.locator('summary').press('Enter');
    await expect(card).toHaveAttribute('open','');
    await checkTone(card,status,'.booking-admin-booking-heading .status-'+status,theme,width);
    await card.locator('summary').press('Enter');
   }
  }
 }
});

const proxyMemberAction='admin.booking.proxy.members';
const memberBookingForm=p=>p.locator('[data-phone-booking-form]');
const memberBookingButton=p=>p.locator('#memberRecordsModal #memberRecordsBook');
async function viewBookingMember(p,code){
  await p.locator('#memberTableBody tr').filter({hasText:code}).locator('[data-action="view-records"]').click();
  await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await expect(p.locator('#memberRecordsIdentity')).toContainText(code);
  await expect(memberBookingButton(p)).toHaveText('代約');
  await expect(memberBookingButton(p)).toBeEnabled();
}
async function checkBookingMember(p,code){
  const form=memberBookingForm(p);
  await expect(form.locator('[data-proxy-member]')).toHaveText('陳小姐（'+code+'）');
  await expect(p.locator('#memberRecordsModal')).toBeHidden();
  await expect(form.locator('[data-booking-identity],[data-member-query],[data-member-results],[data-member-toggle],[data-phone-surname]')).toHaveCount(0);
  await expect(form).not.toContainText('客人姓氏');
}
async function openBookingMember(p,code){
  await viewBookingMember(p,code);
  await memberBookingButton(p).click();
  await checkBookingMember(p,code);
}

test('AC429-01 — from the roster submit one pending booking for the second namesake with eligible technicians only',async({page:p},info)=>{
  await p.setViewportSize?.({width:390,height:844});
  const date=new Date(Date.parse(today()+'T00:00Z')+86400000).toISOString().slice(0,10);
  const s=info.fixture,[a,b]=s.members;
  await viewBookingMember(p,b.memberCode);
  expect(calls(s,'admin.member-records.list').at(-1).payload.lineUserId).toBe(b.lineUserId);
  expect(calls(s,proxyMemberAction)).toHaveLength(0);
  const start=s.calls.length;
  await memberBookingButton(p).evaluate(button=>{button.click();button.click();});
  await checkBookingMember(p,b.memberCode);
  const form=memberBookingForm(p);
  await expect(form).not.toContainText(a.memberCode);
  const reads=s.calls.slice(start).map(c=>c.action);
  for(const action of [proxyMemberAction,'admin.booking.manage.bootstrap','admin.booking.resources.bootstrap'])
    expect(reads.filter(name=>name===action)).toHaveLength(1);
  expect(reads.includes('admin.members.list')).toBe(false);
  expect(calls(s,proxyMemberAction)[0].payload.memberId).toBe(b.memberId);
  await expect(form.locator('[data-phone-salutation]')).toBeDisabled();
  await expect(form.locator('[data-phone-salutation]')).toHaveValue('ms');
  await expect(form.locator('[data-phone-technician]')).toHaveValue('tech-1');
  await expect(form.locator('[data-phone-technician] option')).toHaveCount(1);
  await form.locator('[data-phone-date]').fill(date);
  if(p.setViewportSize)await form.locator('.service-category-trigger').click();
  await form.locator('button[aria-label="增加 QA service"]').click();
  await expect(form.locator('[data-phone-add-person]')).toBeEnabled();
  const slot=form.locator('.booking-phone-slot').filter({hasText:'10:00'});
  await expect(slot).toBeEnabled();
  await slot.click();
  await form.getByRole('button',{name:'送出登記預約申請'}).evaluate(button=>{button.click();button.click();});
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await expect(p.locator('#memberRecordsModalMessage')).toContainText('已送出登記預約申請，等待確認');
  await expect(memberBookingButton(p)).toBeFocused();
  const writes=calls(s,'admin.booking.proxy.create');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload).toMatchObject({memberId:b.memberId,bookingDate:date,startTime:'10:00'});
  expect(writes[0].payload.participants[0].technicianId).toBe('tech-1');
  expect(writes[0].payload.requestId).toMatch(/^PROXY-[0-9a-f-]{36}$/);
  for(const k of ['contactSurname','contactSalutation','lineUserId','benefits','bookingId'])expect(Object.hasOwn(writes[0].payload,k)).toBe(false);
  expect(s.bookings).toHaveLength(1);
  expect(s.bookings[0]).toMatchObject({status:'pending',memberId:b.memberId});
  expect(calls(s,'admin.booking.phone.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.slots')).toHaveLength(0);
  expect(calls(s,'admin.booking.proxy.slots').at(-1).payload.memberId).toBe(b.memberId);
  await click(p,'closeMemberRecordsModal');
  await booking(p,'bookingAdminSettingsSubtab');
  await fill(p,'bookingAdminAdvanceDays','1');
  await click(p,'bookingAdminSaveSettingsButton');
  await expect(p.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
});

async function openGuestRegistration(p){
  await booking(p,'bookingAdminQueueSubtab');
  await click(p,'bookingAdminPhoneCreateButton');
  const form=memberBookingForm(p);
  await expect(form.locator('[data-phone-surname]')).toBeVisible();
  await expect(form.locator('[data-phone-surname]')).toHaveValue('');
  await expect(form.getByRole('button',{name:'確認登記'})).toBeVisible();
  await expect(form.getByRole('button',{name:'既有會員'})).toHaveCount(0);
  await expect(form.locator('[data-booking-identity],[data-proxy-member],[data-member-results],[data-member-query],[data-member-toggle]')).toHaveCount(0);
  return form;
}
const updateBookingAccess=(p,operatorCapabilities,slug='fixture-merchant')=>p.evaluate(({slug,operatorCapabilities})=>window.BusinessWorkspace.apply({
  business:{slug},features:{booking:true,membership:true,points:true,events:true,calendar:true},operatorCapabilities,
}),{slug,operatorCapabilities});

test('AC429-03 — registration without records permission accepts a guest without a surname or a member read',async({page:p},info)=>{
  await expect(p.getByRole('button',{name:'會員 360',exact:true})).toHaveCount(0);
  const {fixture:s}=info,start=s.calls.length;
  const form=await openGuestRegistration(p);
  await form.locator('button[aria-label="增加 QA service"]').click();
  await form.locator('.booking-phone-slot').filter({hasText:'10:00'}).click();
  await form.getByRole('button',{name:'確認登記'}).click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  for(const action of ['admin.members.list','admin.member-records.list',proxyMemberAction,'admin.booking.proxy.create'])
    expect(s.calls.slice(start).filter(c=>c.action===action)).toHaveLength(0);
  const writes=calls(s,'admin.booking.phone.create');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload.contactSurname||'').toBe('');
  expect(s.bookings).toHaveLength(1);
  expect(s.bookings[0]).toMatchObject({memberId:null,status:'confirmed'});
});

test('AC429-04 — close while verifying B, open A and revoke records or booking permission without reusing stale responses',async({page:p},info)=>{
  const {fixture:s}=info,[a,b]=s.members,form=memberBookingForm(p);
  await viewBookingMember(p,b.memberCode);
  const baseline=s.calls.length;
  let release;
  s.hold={action:proxyMemberAction,wait:new Promise(resolve=>{release=resolve;})};
  try{
    await memberBookingButton(p).click();
    await expect(memberBookingButton(p)).toBeDisabled();
    // A single-member read cannot serialize the independent catalog and resource reads.
    for(const action of [proxyMemberAction,'admin.booking.manage.bootstrap','admin.booking.resources.bootstrap'])
      await expect.poll(()=>s.calls.slice(baseline).filter(c=>c.action===action).length).toBe(1);
    await click(p,'closeMemberRecordsModal');
    await openBookingMember(p,a.memberCode);
    await form.locator('[data-phone-note]').fill('只給 A');
  }finally{release();}
  await expect(form.locator('[data-proxy-member]')).toContainText(a.memberCode);
  await expect(form.locator('[data-phone-note]')).toHaveValue('只給 A');
  expect(calls(s,proxyMemberAction).map(c=>c.payload.memberId)).toEqual([b.memberId,a.memberId]);
  await updateBookingAccess(p,{bookingCancel:true,memberRecords:false});
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  await expect(form).toHaveCount(0);
  await p.reload();
  await openBookingMember(p,b.memberCode);
  await updateBookingAccess(p,{bookingCancel:false,memberRecords:true});
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  await expect(form).toHaveCount(0);
  await expect(memberBookingButton(p)).toBeHidden();
  expect(calls(s,'admin.booking.proxy.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC429-05 — keyboard retry returns to 360, clears B’s quote and note for A, and closes on store change',async({page:p},info)=>{
  const {fixture:s}=info,[a,b]=s.members,form=memberBookingForm(p);
  if(p.setViewportSize){
    await p.setViewportSize({width:320,height:730});
    await p.addScriptTag({url:'/dialog-accessibility.js'});
    await p.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
  }
  await viewBookingMember(p,b.memberCode);
  s.fault={action:proxyMemberAction,code:'TEMPORARY_ERROR',status:503,message:'稍後重試'};
  const book=memberBookingButton(p);
  if(p.setViewportSize){await book.focus();await p.keyboard.press('Enter');}else await book.click();
  await expect(p.locator('#memberRecordsModalMessage')).toBeVisible();
  await expect(book).toBeFocused();
  await expect(form).toHaveCount(0);
  if(p.setViewportSize)await p.keyboard.press('Enter');else await book.click();
  await checkBookingMember(p,b.memberCode);
  if(p.setViewportSize){
    expect(await form.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
    await form.locator('.service-category-trigger').click();
  }
  await form.locator('button[aria-label="增加 QA service"]').click();
  await form.locator('.booking-phone-slot').filter({hasText:'10:00'}).click();
  await form.locator('[data-phone-note]').fill('B 的會員備註');
  if(p.setViewportSize)await p.keyboard.press('Escape');else await click(p,'bookingAdminCrudModalClose');
  await expect(form).toHaveCount(0);
  await expect(p.locator('#memberRecordsModal')).toBeVisible();
  await expect(p.locator('#memberRecordsIdentity')).toContainText(b.memberCode);
  await expect(book).toBeFocused();
  await click(p,'closeMemberRecordsModal');
  await openBookingMember(p,a.memberCode);
  await expect(form.locator('[data-phone-note]')).toHaveValue('');
  await expect(form.locator('.booking-phone-slot')).toHaveCount(0);
  await expect(form.getByRole('button',{name:'送出登記預約申請'})).toBeDisabled();
  expect(calls(s,proxyMemberAction).map(c=>c.payload.memberId)).toEqual([b.memberId,b.memberId,a.memberId]);
  await updateBookingAccess(p,{bookingCancel:true,memberRecords:true},'other-merchant');
  await expect(form).toHaveCount(0);
  expect(calls(s,'admin.booking.proxy.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC429-06 — missing eligibility, mismatched member and denied access cannot open either registration form',async({page:p},info)=>{
  const {fixture:s}=info,[a,b]=s.members,form=memberBookingForm(p);
  const book=memberBookingButton(p),message=p.locator('#memberRecordsModalMessage');
  await updateBookingAccess(p,{bookingCancel:false,memberRecords:true});
  await openMember360(p);
  await expect(p.locator('#memberRecordsOverview .member-records-loading')).toHaveCount(0);
  await expect(book).toHaveCount(0);
  expect(calls(s,proxyMemberAction)).toHaveLength(0);
  await click(p,'closeMemberRecordsModal');
  await updateBookingAccess(p,{bookingCancel:true,memberRecords:true});
  await viewBookingMember(p,b.memberCode);
  s.proxyMembers=[];
  await book.click();
  await expect(message).toContainText('不符合資格');
  await expect(form).toHaveCount(0);
  s.proxyMembers=[{...b,memberCode:a.memberCode}];
  await book.click();
  await expect(message).toContainText('無法核對');
  await expect(form).toHaveCount(0);
  s.fault={action:proxyMemberAction,status:403,code:'BUSINESS_FORBIDDEN',message:'代約權限已撤回'};
  await book.click();
  await expect(message).toContainText('代約權限已撤回');
  expect(calls(s,proxyMemberAction)).toHaveLength(3);
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  await expect(form).toHaveCount(0);
  expect(calls(s,'admin.booking.proxy.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.create')).toHaveLength(0);
});

test('AC429-07 — a late member quote never reaches the independent confirmed guest registration',async({page:p},info)=>{
  const {fixture:s}=info;
  await openBookingMember(p,s.members[1].memberCode);
  const form=memberBookingForm(p);
  await form.locator('[data-phone-note]').fill('會員備註');
  const add=()=>form.locator('button[aria-label="增加 QA service"]').click();
  let release;
  s.hold={action:'admin.booking.proxy.slots',wait:new Promise(resolve=>{release=resolve;})};
  try{
    await add();
    await expect.poll(()=>calls(s,'admin.booking.proxy.slots').length).toBe(1);
    await click(p,'bookingAdminCrudModalClose');
    await expect(memberBookingButton(p)).toBeFocused();
    await click(p,'closeMemberRecordsModal');
    await openGuestRegistration(p);
  }finally{release();}
  await expect(form.locator('[data-phone-technician],.booking-phone-slot')).toHaveCount(0);
  await expect(form.locator('[data-phone-note]')).toHaveValue('');
  await expect(form.getByRole('button',{name:'確認登記'})).toBeDisabled();
  await form.locator('[data-phone-surname]').fill('林');
  await add();
  await form.locator('.booking-phone-slot').filter({hasText:'10:00'}).click();
  await form.getByRole('button',{name:'確認登記'}).click();
  await expect(p.locator('#bookingAdminCrudModal')).toBeHidden();
  expect(calls(s,proxyMemberAction)).toHaveLength(1);
  expect(calls(s,'admin.booking.proxy.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.slots')).toHaveLength(1);
  const writes=calls(s,'admin.booking.phone.create');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload).toMatchObject({contactSurname:'林',contactSalutation:'mr',adminNote:''});
  for(const k of ['memberId','memberCode','lineUserId','benefits'])expect(Object.hasOwn(writes[0].payload,k)).toBe(false);
  expect(s.bookings.find(b=>b.requestId===writes[0].payload.requestId)).toMatchObject({memberId:null,status:'confirmed'});
});

test('AC429-08 — a delayed member lookup cannot reopen the previous merchant’s profile or form after switching shops',async({page:p},info)=>{
  const {fixture:s}=info,b=s.members[1],book=memberBookingButton(p);
  await viewBookingMember(p,b.memberCode);
  let release,reply;
  s.hold={action:proxyMemberAction,wait:new Promise(resolve=>{release=resolve;})};
  try{
    await book.click();
    await expect(book).toBeDisabled();
    await expect.poll(()=>calls(s,proxyMemberAction).length).toBe(1);
    expect(calls(s,proxyMemberAction)[0].payload.memberId).toBe(b.memberId);
    // Only the merchant changes. The operator retains both permissions.
    await updateBookingAccess(p,{bookingCancel:true,memberRecords:true},'other-merchant');
    reply=p.waitForResponse?.(r=>r.url().endsWith('/functions/v1/booking-api') &&
      r.request().postDataJSON()?.action===proxyMemberAction);
  }finally{release();}
  // Drain the held response in both Chromium and the DOM integration runner.
  if(reply)await (await reply).finished();
  else await expect.poll(()=>p.pending).toBe(0);
  await expect(memberBookingForm(p)).toHaveCount(0);
  await expect(p.locator('#memberRecordsModal')).toBeHidden();
  await expect(p.locator('#memberRecordsIdentity')).toHaveText('');
  await expect(book).toHaveCount(0);
  expect(await p.evaluate(()=>window.MemberAdminProxyBooking.pending())).toBe(false);
  expect(calls(s,'admin.booking.proxy.create')).toHaveLength(0);
  expect(calls(s,'admin.booking.phone.create')).toHaveLength(0);
});
