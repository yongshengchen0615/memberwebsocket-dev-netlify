const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

async function fitsViewport(page,locator) {
  const bounds=await locator.evaluate(el=>({
    left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,
    viewport:window.innerWidth,overflow:el.scrollWidth-el.clientWidth,
  }));
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewport+1);
  expect(bounds.overflow).toBeLessThanOrEqual(1);
}

for(const variant of [
  {name:'desktop light',width:1280,theme:'light'},
  {name:'desktop dark',width:1280,theme:'dark'},
  {name:'mobile light',width:320,theme:'light'},
  {name:'mobile dark',width:390,theme:'dark'},
])test('settings layout '+variant.name,async({page},info)=>{
  await page.setViewportSize({width:variant.width,height:900});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  // Render production HTML, CSS and behavior against an isolated local transport.
  await page.route('https://**',route=>route.abort());
  // Fail the retired calendar extension deterministically if an unexpected caller
  // reintroduces it. Current bootstrap must use the authenticated canonical API,
  // so opening the admin shell must not issue a legacy extension request.
  let unavailableGrantReads=0;
  const unavailableGrant=route=>{
    unavailableGrantReads++;
    return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({
      ok:false,error:{code:'FIXTURE_SERVICE_UNAVAILABLE',message:'QA grant automation is intentionally unavailable'}
    })});
  };
  await page.route('https://fixture.supabase.co/functions/v1/grant-automation',unavailableGrant);
  await page.route(host.base+'/functions/v1/grant-automation',unavailableGrant);
  const savedPolicy=fixture();
  Object.assign(savedPolicy.settings,{slotBufferMinutes:10,maxEndOverrunMinutes:30});
  host.sessions.set(info.testId,savedPolicy);
  await page.goto(host.base+'/admin/?run='+info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  expect(unavailableGrantReads).toBe(0);
  expect(host.sessions.get(info.testId).calls.some(call => call.action === 'admin.bootstrap')).toBe(true);
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,variant.theme);
  const topbar=page.locator('#adminView > .topbar');await fitsViewport(page,topbar);
  if(variant.width<=640) {
    const title=await topbar.locator('h1').boundingBox();const account=await topbar.locator('.account-menu').boundingBox();
    expect(title.y+title.height).toBeLessThanOrEqual(account.y);
    const lineHeight=await topbar.locator('h1').evaluate(el=>parseFloat(getComputedStyle(el).lineHeight));
    expect(title.height).toBeLessThanOrEqual(lineHeight+1);
  }
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminSettingsSubtab').click();
  const settingsForm=page.locator('#bookingAdminSettingsForm');
  const draftStatus=page.locator('#bookingAdminDraftStatus');
  const draftPhone=page.locator('#bookingAdminPhoneNumber');
  const originalPhone=await draftPhone.inputValue();
  await expect(draftStatus).toContainText('尚未修改');
  await expect(page.locator('#bookingAdminDiscardSettingsButton')).toBeDisabled();
  await expect(settingsForm.locator('#bookingAdminMaxEndOverrunMinutes,#bookingAdminSlotBufferMinutes')).toHaveCount(0);
  await expect(page.locator('#bookingAdminHoursPreview')).toContainText('30 分鐘');
  await fitsViewport(page,settingsForm);
  const pendingCap=settingsForm.getByRole('spinbutton',{name:'每位用戶待確認預約上限'});
  await expect(pendingCap).toHaveValue('0');
  await pendingCap.fill('101');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  expect(host.sessions.get(info.testId).calls.filter(item=>item.action==='admin.booking.settings.save')).toHaveLength(0);
  await pendingCap.fill('2');
  await draftPhone.fill('06-1234566');
  await expect(draftStatus).toContainText('未儲存');
  await expect(page.locator('#bookingAdminDiscardSettingsButton')).toBeEnabled();
  await page.locator('#bookingTab').click(); // Background refresh must not clobber pending edits.
  await expect(draftPhone).toHaveValue('06-1234566');
  await expect(pendingCap).toHaveValue('2');
  await page.locator('#bookingAdminDiscardSettingsButton').click();
  await expect(draftPhone).toHaveValue(originalPhone);
  await expect(pendingCap).toHaveValue('0');
  await expect(draftStatus).toContainText('尚未修改');
  await draftPhone.fill('06-1234567');
  await pendingCap.fill('1');
  if(variant.name==='desktop light') {
    const transport=host.sessions.get(info.testId);
    let releaseWrite;
    transport.hold={action:'admin.booking.settings.save',wait:new Promise(resolve=>{releaseWrite=resolve;})};
    try {
      await page.locator('#bookingAdminSaveSettingsButton').click();
      await expect(page.locator('#bookingAdminSaveSettingsButton')).toBeDisabled();
      await expect(draftPhone).toBeDisabled();
      await expect(draftStatus).toContainText('正在儲存');
      const beforeRelease=transport.calls.filter(item=>item.action==='admin.booking.settings.save').length;
      expect(beforeRelease).toBe(1);
    } finally { releaseWrite(); }
  } else {
    await page.locator('#bookingAdminSaveSettingsButton').click();
  }
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  await expect(draftStatus).toContainText('尚未修改');
  await expect(host.sessions.get(info.testId).settings.phoneBookingNumber).toBe('06-1234567');
  const policyWrites=host.sessions.get(info.testId).calls.filter(item=>item.action==='admin.booking.settings.save');
  expect(policyWrites.at(-1).payload.pendingBookingLimit).toBe(1);
  await expect(pendingCap).toHaveValue('1');
  expect(policyWrites.at(-1).payload).not.toHaveProperty('maxEndOverrunMinutes');
  expect(policyWrites.at(-1).payload).not.toHaveProperty('slotBufferMinutes');
  expect(host.sessions.get(info.testId).settings.maxEndOverrunMinutes).toBe(30);
  expect(host.sessions.get(info.testId).settings.slotBufferMinutes).toBe(10);
  // Transport failure may represent an unknown write result: leave the input intact.
  host.sessions.get(info.testId).fault={action:'admin.booking.settings.save',code:'API_RESPONSE_UNCERTAIN'};
  await draftPhone.fill('06-1234568');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('無法確認');
  await expect(draftPhone).toHaveValue('06-1234568');
  await expect(page.locator('#bookingAdminDiscardSettingsButton')).toBeEnabled();
  await page.locator('#bookingAdminDiscardSettingsButton').click();
  await expect(draftPhone).toHaveValue('06-1234567');
  const session=host.sessions.get(info.testId);
  const viewedVersion=session.settings.updatedAt;
  await draftPhone.fill('06-1234569');
  session.settings.updatedAt='2030-01-01T00:00:00.000Z';
  await page.locator('#bookingTab').click();
  await expect(draftPhone).toHaveValue('06-1234569');
  await expect(draftStatus).toContainText('伺服器已有新版設定');
  session.fault={action:'admin.booking.settings.save',code:'BOOKING_SETTINGS_CONFLICT'};
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('版本已變更');
  const writes=session.calls.filter(item=>item.action==='admin.booking.settings.save');
  expect(writes.at(-1).payload.expectedUpdatedAt).toBe(viewedVersion);
  await expect(draftPhone).toHaveValue('06-1234569');
  await page.locator('#bookingAdminDiscardSettingsButton').click();
  await expect(draftPhone).toHaveValue('06-1234567');
  // The booking notice moved to Messages. Verify the single-save UI separately
  // in each real browser viewport and theme rather than reaching into a hidden form.
  await page.locator('#bookingAdminMessagesSubtab').click();
  const messagesForm=page.locator('#bookingAdminMessagesForm');
  const messageNotice=page.locator('#bookingAdminNotice');
  const onsiteMessage=page.locator('#bookingAdminOnsiteEditMessage');
  const holidayMessage=page.locator('#bookingAdminHolidayNotice');
  const outOfRangeMessage=page.locator('#bookingAdminOutOfRangeNotice');
  await expect(holidayMessage).toHaveValue('');
  await expect(outOfRangeMessage).toHaveValue('');
  await expect(onsiteMessage).toHaveValue('此預約已超過線上可修改時間，請至現場洽詢修改預約。');
  const messageStatus=page.locator('#bookingAdminMessagesDraftStatus');
  const oldNotice=await messageNotice.inputValue();
  await fitsViewport(page,messagesForm);
  await expect(messagesForm.locator('button[type="submit"]')).toHaveCount(1);
  await expect(page.locator('#bookingAdminMessagesSave')).toBeDisabled();
  await messageNotice.fill('QA booking notice draft');
  await expect(messageStatus).toContainText('未儲存');
  await page.locator('#bookingTab').click();
  await expect(messageNotice).toHaveValue('QA booking notice draft');
  await page.locator('#bookingAdminMessagesDiscard').click();
  await expect(messageNotice).toHaveValue(oldNotice);
  await messageNotice.fill('QA booking notice persisted '+variant.name);
  await onsiteMessage.fill(' ');
  await page.locator('#bookingAdminMessagesSave').click();
  await expect(page.locator('#bookingAdminMessagesStatus')).toContainText('現場修改提醒必須為 1–400 字');
  await onsiteMessage.fill('請攜帶預約資訊到現場辦理修改 '+variant.name);
  await holidayMessage.fill('技師休假提醒：請另選日期。 '+variant.name);
  await outOfRangeMessage.fill('超出線上預約範圍：請另選日期。 '+variant.name);
  await expect(page.locator('#bookingAdminHolidayNoticeCount')).toContainText('400 字');
  await expect(page.locator('#bookingAdminOutOfRangeNoticeCount')).toContainText('400 字');
  await page.locator('#bookingAdminMessagesSave').click();
  await expect(page.locator('#bookingAdminRejectionMessage')).toHaveCount(0);
  await expect(page.locator('#bookingAdminMessagesStatus')).toContainText('六項訊息已一次儲存');
  expect(host.sessions.get(info.testId).settings.onsiteEditMessage).toBe('請攜帶預約資訊到現場辦理修改 '+variant.name);
  expect(host.sessions.get(info.testId).settings.holidayNotice).toBe('技師休假提醒：請另選日期。 '+variant.name);
  expect(host.sessions.get(info.testId).settings.outOfRangeNotice).toBe('超出線上預約範圍：請另選日期。 '+variant.name);
  await expect(holidayMessage).toHaveValue('技師休假提醒：請另選日期。 '+variant.name);
  await expect(outOfRangeMessage).toHaveValue('超出線上預約範圍：請另選日期。 '+variant.name);
  expect(host.sessions.get(info.testId).settings.bookingNotice).toBe('QA booking notice persisted '+variant.name);
  await expect(messageStatus).toContainText('沒有未儲存的變更');
  await page.locator('#bookingAdminRiskSubtab').click();
  await expect(page.locator('#bookingAdminRiskPanel')).toBeVisible();
  await expect(page.locator('#bookingAdminSettingsPanel')).toBeHidden();
  await fitsViewport(page,page.locator('#bookingAdminRiskPanel'));
  await page.locator('#bookingAdminRiskOpenAdvanceSettings').click();
  await expect(page.locator('#bookingAdminSettingsPanel')).toBeVisible();
  await expect(page.locator('#bookingAdminAdvanceDays')).toBeFocused();
  await page.locator('#bookingAdminRiskSubtab').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#bookingAdminQueueSubtab')).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Home');
  await expect(page.locator('#bookingAdminSettingsSubtab')).toHaveAttribute('aria-selected','true');
  await page.locator('#technicianTab').click();
  await expect(page.locator('#bookingAdminTechniciansSubtab')).toHaveAttribute('aria-selected','true');
  await page.locator('#bookingAdminTechniciansSubtab').click();
  const policy=page.locator('#bookingAdminPartySizeForm');
  await expect(policy).toBeVisible();
  await expect(page.locator('#bookingAdminPrimaryTechnician')).toHaveValue('tech-1');
  await fitsViewport(page,policy);
  const fields=await Promise.all(['bookingAdminPrimaryTechnician','bookingAdminMaxPartySize'].map(id=>page.locator('#'+id).boundingBox()));
  if(variant.width>640)expect(Math.abs(fields[0].y-fields[1].y)).toBeLessThanOrEqual(1);
  else expect(fields[1].y).toBeGreaterThan(fields[0].y+fields[0].height);
  await expect(page.locator('#bookingAdminRequirePrimaryTechnician')).toHaveCount(0);
  await page.locator('#bookingAdminPrimaryTechnician').selectOption('');
  await expect(page.locator('#bookingAdminPrimaryRequirementHint')).toContainText('不必預約主要技師');
  expect(fields[0].height).toBeGreaterThanOrEqual(44);
  const save=await page.locator('#bookingAdminSavePartySizeButton').boundingBox();expect(save.height).toBeGreaterThanOrEqual(44);
  const policyImage=info.outputPath('primary-technician-settings.png');
  if(variant.width<=640) {
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({fullPage:true,path:policyImage});
  } else await policy.screenshot({path:policyImage});
  await info.attach('primary-technician-settings',{path:policyImage,contentType:'image/png'});

  await page.locator('#eventsTab').click();await page.locator('#newEventTicketButton').click();
  await page.locator('#eventTicketType').selectOption('fixed');
  const notification=page.locator('.fixed-ticket-notification');
  await expect(notification).toBeVisible();await fitsViewport(page,notification);
  await page.locator('#fixedTicketNotifyTime').fill('09:30');
  await expect(page.locator('#fixedTicketNotifySummary')).toContainText('09:30');
  await page.locator('#fixedTicketNotifyLine').uncheck();
  const notifyCheckbox=await page.locator('#fixedTicketNotifyLine').boundingBox();expect(notifyCheckbox.height).toBeLessThanOrEqual(24);
  await expect(page.locator('#fixedTicketNotifySummary')).toContainText('票券仍會依週期發放');
  await expect(page.locator('#fixedTicketNotifyTime')).toHaveValue('09:30');
  await page.locator('.fixed-ticket-notification-details summary').click();
  await expect(page.locator('.fixed-ticket-notification-details p')).toBeVisible();
  await fitsViewport(page,notification);
  const notificationImage=info.outputPath('fixed-ticket-notification-off.png');
  await notification.screenshot({path:notificationImage});
  await info.attach('fixed-ticket-notification-off',{path:notificationImage,contentType:'image/png'});
  await page.locator('#fixedTicketNotifyLine').check();
  await expect(page.locator('#fixedTicketNotifySummary')).toContainText('09:30');
  expect(errors).toEqual([]);expect(host.sessions.get(info.testId).unexpected).toEqual([]);
});

test('unified membership tier editor retains correct columns after ui-polish.css',async({page},info)=>{
  await page.route('https://**',route=>route.abort());
  await page.goto(host.base+'/admin/?run='+info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#memberTierSettingsTab').click();
  const grid=page.locator('#tierSettingsForm .tier-settings-grid');
  await expect(grid.locator('.tier-combined-card')).toHaveCount(4);
  for(const width of [390,640,760,980,1100,1280]){
    await page.setViewportSize({width,height:900});
    const layout=await grid.evaluate(element=>{
      const style=getComputedStyle(element);
      const cards=[...element.querySelectorAll('.tier-combined-card')];
      return {
        display:style.display,
        tracks:style.gridTemplateColumns.trim().split(/\s+/).length,
        cardsInViewport:cards.every(card=>card.getBoundingClientRect().right<=window.innerWidth+1),
      };
    });
    expect(layout.display,'grid display at '+width+'px').toBe('grid');
    expect(layout.tracks,'tier card columns at '+width+'px').toBe(width<=1100?1:2);
    expect(layout.cardsInViewport,'tier card overflow at '+width+'px').toBe(true);
  }
  expect(host.sessions.get(info.testId).unexpected).toEqual([]);
});


test('roster mode hides obsolete shop hours and retains slot settings',async({page},info)=>{
  const synthetic=fixture();
  synthetic.settings.technicianHoursEnabled=true;
  synthetic.settings.rosterHours={source:'primary',startTime:'09:00',endTime:'17:00',endsNextDay:false};
  host.sessions.set(info.testId,synthetic);
  await page.setViewportSize({width:320,height:900});
  await page.route('https://**',route=>route.abort());
  await page.goto(host.base+'/admin/?run='+info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminSettingsSubtab').click();
  for (const id of ['bookingAdminStartTime','bookingAdminEndTime','bookingAdminMaxEndOverrunMinutes']) {
    await expect(page.locator('#'+id)).toBeHidden();
  }
  await expect(page.locator('#bookingAdminHoursPreview')).toContainText('主要技師班表：09:00～17:00');
  const interval=page.locator('#bookingAdminSlotInterval');
  await interval.fill('15');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  const latest=synthetic.calls.findLast(entry=>entry.action==='admin.booking.settings.save').payload;
  expect(latest.slotIntervalMinutes).toBe(15);
  for (const key of ['workStartTime','workEndTime','maxEndOverrunMinutes']) expect(latest).not.toHaveProperty(key);
  expect(synthetic.settings.workStartTime).toBe('09:00');
  await page.reload();
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminSettingsSubtab').click();
  await expect(interval).toHaveValue('15');
  await expect(page.locator('#bookingAdminStartTime')).toBeHidden();
});

test('AC-STORE-NAME-005: shared settings renames the included service without changing minutes',async({page},info)=>{
  const synthetic=fixture();
  synthetic.settings.storeServiceMinutes=25;
  host.sessions.set(info.testId,synthetic);
  await page.setViewportSize({width:320,height:900});
  await page.route('https://**',route=>route.abort());
  const open=async()=>{
    await page.locator('#bookingTab').click();
    await page.locator('#bookingAdminSettingsSubtab').click();
  };
  await page.goto(host.base+'/admin/?run='+info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  await open();
  const label=page.getByRole('textbox',{name:'店內服務名稱'});
  await expect(label).toHaveValue('店內服務',{timeout:3000});
  await fitsViewport(page,label);
  await label.fill('到店暖身');
  await expect(page.locator('#bookingAdminSaveSettingsButton')).toBeEnabled();
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  const writes=synthetic.calls.filter(entry=>entry.action==='admin.booking.settings.save');
  expect(writes).toHaveLength(1);
  expect(writes[0].payload).toMatchObject({storeServiceName:'到店暖身',storeServiceMinutes:25});
  expect(writes[0].payload.expectedUpdatedAt).toBeTruthy();
  await page.reload();
  await open();
  await expect(label).toHaveValue('到店暖身');
  await expect(page.locator('#bookingAdminStoreServiceMinutes')).toHaveValue('25');
});
