const { test, expect } = require('playwright/test');
const { startFixture, today, version } = require('./admin-fixture.cjs');

let host;
test.beforeAll(async () => { host = await startFixture(); });
test.afterAll(async () => { await host.close(); });
test.beforeEach(async ({ page }, info) => {
  await page.goto(host.base + '/admin/?run=' + encodeURIComponent(info.testId));
  await expect(page.locator('#adminView')).toBeVisible();
});

async function createOnDay(page, gridId, kind) {
  const workspace = page.locator({adminCalendarGrid:'#calendarPanel .admin-calendar',eventTicketCalendarGrid:'#eventTicketCalendarWorkspace',bookingOverviewCalendarGrid:'#bookingOverviewCalendarWorkspace'}[gridId]);
  await expect(workspace.locator('[data-calendar-day-view]')).toBeVisible();
  await workspace.locator('[data-calendar-add]').click();
  await workspace.locator('[data-calendar-create="' + kind + '"]').click();
}

test('AC-014: entire blank day tile opens its day view with creation limited to activity and ticket calendars', async ({ page }) => {
  await page.locator('#calendarTab').click();
  await expect(page.locator('#adminCalendarGrid')).toBeVisible();
  const memberDay = page.locator('#adminCalendarGrid .admin-calendar-day[data-admin-calendar-date]').first();
  const activityDate = await memberDay.getAttribute('data-admin-calendar-date');
  await memberDay.click({ position: { x: 16, y: 70 } });
  await createOnDay(page, 'adminCalendarGrid', 'activity');
  await expect(page.locator('#calendarEditorModal')).toBeVisible();
  await expect(page.locator('#calendarItemType')).toHaveValue('event');
  await expect(page.locator('#calendarItemStartsOn')).toHaveValue(activityDate);
  await expect(page.locator('#calendarItemVisibilityPolicy')).toBeVisible();
  await page.locator('#calendarEditorModal .editor-modal-close').click();

  await page.locator('#eventsTab').click();
  const ticketDay = page.locator('#eventTicketCalendarGrid .admin-calendar-day[data-ticket-calendar-date]').first();
  const ticketDate = await ticketDay.getAttribute('data-ticket-calendar-date');
  await ticketDay.click({ position: { x: 16, y: 70 } });
  await createOnDay(page, 'eventTicketCalendarGrid', 'ticket');
  await expect(page.locator('#eventTicketEditorModal')).toBeVisible();
  await expect(page.locator('#eventTicketStartsOn')).toHaveValue(ticketDate);
  await expect(page.locator('#eventTicketVisibilityPolicy')).toHaveValue('eligible_only');
  await page.locator('#eventTicketEditorModal .editor-modal-close').click();

  await page.locator('#bookingTab').click();
  const bookingDay = page.locator('#bookingOverviewCalendarGrid .admin-calendar-day[data-booking-calendar-date]').first();
  await bookingDay.click({ position: { x: 16, y: 70 } });
  await expect(page.locator('#bookingOverviewCalendarWorkspace [data-calendar-day-view]')).toBeVisible();
  await expect(page.locator('#bookingPanel [data-calendar-add], #bookingStoreHolidayCreate')).toHaveCount(0);
  await expect(page.locator('#calendarEditorModal')).toBeHidden();
});

test('AC-015: existing legacy closure can only be archived after confirmation', async ({ page }, info) => {
  const date = '2099-12-01';
  const stored = {calendarItemId:'legacy-holiday',itemType:'holiday',title:'QA 店休日',status:'active',startsOn:date,endsOn:date,updatedAt:'2026-12-05T00:00:00Z'};
  const fixture = host.sessions.get(info.testId);
  fixture.calendarItems.push(stored,
    {...stored,calendarItemId:'old',title:'已過去',startsOn:'2020-01-01',endsOn:'2020-01-02'},
    {...stored,calendarItemId:'draft',title:'未生效',status:'draft'});
  await page.goto(page.url()+'&legacyClosureScope=1');
  await expect(page.locator('#adminView')).toBeVisible();
  await page.evaluate(()=>window.BusinessWorkspace.apply({business:{slug:'fixture-legacy'},features:{booking:true,membership:true,calendar:false}}));
  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingStoreHolidays, [data-booking-calendar-holiday-id]')).toHaveCount(0);
  await expect(page.locator('#calendarTab')).toBeHidden();
  const panel = page.locator('#calendarLegacyClosures');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button')).toHaveCount(1);
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(page.locator('#calendarEditorModal')).toBeHidden();
  const clear = panel.getByRole('button',{name:/解除限制：QA 店休日/});
  page.once('dialog', dialog => dialog.dismiss());
  await clear.click();
  expect(fixture.calendarItems[0]).toEqual(stored);
  expect(fixture.calls.filter(call=>call.action==='admin.booking.legacy-closures.archive')).toHaveLength(0);
  fixture.fault = {action:'admin.booking.legacy-closures.archive',code:'CONFLICT'};
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  await expect(page.locator('#calendarLegacyClosureStatus')).toContainText('重新整理');
  expect(fixture.calendarItems[0]).toEqual(stored);
  const current = {...stored,updatedAt:'2026-12-05T00:10:00Z'};
  fixture.calendarItems[0] = current;
  await page.reload();
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#bookingTab').click();
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  await expect.poll(()=>fixture.calendarItems.find(row=>row.calendarItemId===stored.calendarItemId)?.status).toBe('archived');
  expect(fixture.calendarItems[0]).toMatchObject({...stored,status:'archived',updatedAt:expect.any(String)});
  expect(fixture.calendarItems.slice(1).map(row=>row.status)).toEqual(['active','draft']);
  const saves=fixture.calls.filter(call=>call.action==='admin.booking.legacy-closures.archive');
  expect(saves).toHaveLength(2);
  expect(saves[1].payload).toMatchObject({business:'fixture-legacy',calendarItemId:stored.calendarItemId,expectedUpdatedAt:current.updatedAt});
  expect(Object.hasOwn(saves[1].payload,'calendarItem')).toBe(false);
  expect(fixture.calls.filter(call=>call.action==='admin.calendar-items.delete')).toHaveLength(0);
  await expect(panel).toBeHidden();
  await page.reload();
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#bookingTab').click();
  await expect(panel).toBeHidden();
  fixture.legacyOperator=true;
  fixture.calendarItems[0]={...stored};
  await page.reload();
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#bookingTab').click();
  await expect.poll(()=>fixture.calls.filter(call=>call.action==='admin.booking.legacy-closures.list').length).toBeGreaterThan(2);
  await expect(panel).toBeHidden();
  expect(fixture.calendarItems[0].status).toBe('active');
});

test('AC-016: independent member-event audience and visibility choices round-trip through the editor', async ({ page }, info) => {
  await page.locator('#calendarTab').click();
  await page.locator('#adminCalendarGrid .admin-calendar-day[data-admin-calendar-date]').first().click({ position: { x: 16, y: 70 } });
  await createOnDay(page, 'adminCalendarGrid', 'activity');
  await page.locator('#calendarItemTitle').fill('QA 白金專屬活動');
  await page.locator('#calendarItemStatus').selectOption('draft');
  for (const tier of ['general', 'silver', 'gold']) {
    await page.locator('#calendarItemAllowedTiers input[value="' + tier + '"]').uncheck();
  }
  await page.locator('#calendarItemVisibilityPolicy').selectOption('higher_preview');
  await page.locator('#saveCalendarItemButton').click();
  await expect.poll(() => host.sessions.get(info.testId).calendarItems.length).toBe(1);
  const row = host.sessions.get(info.testId).calendarItems[0];
  expect(row.allowedTierKeys).toEqual(['platinum']);
  expect(row.visibilityPolicy).toBe('higher_preview');
  await page.locator('#calendarEditorModal .editor-modal-close').click();
  await page.locator('#calendarPanel [data-calendar-entry="' + row.calendarItemId + '"]').first().click();
  await expect(page.locator('#calendarItemVisibilityPolicy')).toHaveValue('higher_preview');
  await expect(page.locator('#calendarItemAllowedTiers input[value="platinum"]')).toBeChecked();
});

test('AC-017: light and dark schemes color all calendar tiles with the shared design tokens', async ({ page }) => {
  for (const [tab, grid] of [['calendarTab', 'adminCalendarGrid'], ['eventsTab', 'eventTicketCalendarGrid'], ['bookingTab', 'bookingOverviewCalendarGrid']]) {
    await page.locator('#' + tab).click();
    await expect(page.locator('#' + grid)).toBeVisible();
    const tiles = page.locator('#' + grid + ' .admin-calendar-day:not(.admin-calendar-day-empty)');
    const values = [];
    for (const theme of ['light', 'dark']) {
      await page.evaluate((themeName) => window.LumenTheme.set(themeName), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const actual = await tiles.first().evaluate((node) => {
        const tile = getComputedStyle(node);
        return { background: tile.backgroundColor, foreground: tile.color, border: tile.borderTopColor };
      });
      values.push(actual);
      expect(actual.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(actual.foreground).not.toBe(actual.background);
    }
    expect(values[0].background).not.toBe(values[1].background);
    expect(values[0].foreground).not.toBe(values[1].foreground);
  }
});


test('AC-018: activity-ticket calendar checkbox can be enabled, saved, read back and disabled', async ({ page }, info) => {
  await page.locator('#eventsTab').click();
  await page.locator('#newEventTicketButton').click();
  await expect(page.locator('#eventTicketEditorModal')).toBeVisible();
  await page.locator('#eventTicketTitle').fill('QA 可切換日曆活動');
  await page.locator('#eventTicketDescription').fill('活動說明');
  await page.locator('#eventTicketUsageMethod').fill('櫃檯出示');
  await page.locator('#eventTicketUsageInstructions').fill('出示票券由櫃檯確認');
  await page.locator('#eventTicketStatus').selectOption('draft');
  await page.locator('#eventTicketStartsOn').fill('2026-12-20');
  await expect(page.locator('#eventTicketAddToCalendar')).toBeEnabled();
  await page.locator('#eventTicketAddToCalendar').check();
  await page.locator('#saveEventTicketButton').click();
  await expect.poll(() => host.sessions.get(info.testId).calendarItems.length).toBe(1);
  const linked = host.sessions.get(info.testId).calendarItems[0];
  const ticket = host.sessions.get(info.testId).eventTickets[0];
  expect(linked.itemType).toBe('event');
  expect(linked.startsOn).toBe('2026-12-20');
  expect(linked.visibilityPolicy).toBe('eligible_only');
  expect(new URL(linked.linkUrl).searchParams.get('eventTicketId')).toBe(ticket.eventTicketId);

  await page.locator('#eventTicketEditorModal .editor-modal-close').click();
  await page.locator('#eventTicketListItems [data-event-ticket-id="' + ticket.eventTicketId + '"]').click();
  await expect(page.locator('#eventTicketAddToCalendar')).toBeEnabled();
  await expect(page.locator('#eventTicketAddToCalendar')).toBeChecked();
  await page.locator('#eventTicketAddToCalendar').uncheck();
  await page.locator('#saveEventTicketButton').click();
  await expect.poll(() => host.sessions.get(info.testId).calendarItems.length).toBe(0);
  expect(host.sessions.get(info.testId).eventTickets).toHaveLength(1);
});

test('AC-OPERATOR-LISTED-009: calendar party rules do not submit event-ticket or activity metadata',async({page},info)=>{
 const data=host.sessions.get(info.testId);
 data.features={membership:true,events:true,calendar:true,booking:false};
 data.operatorCapabilities={memberRecords:true,offerRules:{events:{full:false,groups:[]},calendar:{full:false,groups:['party']}}};
 data.calendarItems.push({calendarItemId:'calendar-scope-1',itemType:'event',title:'指定活動條件',description:'活動說明',
  status:'active',startsOn:today(),endsOn:today(),updatedAt:version,allowedTierKeys:['general'],visibilityPolicy:'eligible_only',
  requiredServiceIds:[],requiredServiceGroups:[],requiredServiceMatchMode:'any',minBookingAmountMode:'none',
  minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0});
 await page.reload();
 await page.locator('#calendarTab').click();
 await expect(page.locator('#newCalendarItemButton')).toBeDisabled();
 await page.getByRole('button',{name:'編輯會員活動：指定活動條件',exact:true}).click();
 await expect(page.locator('#calendarItemTitle')).toBeDisabled();
 await expect(page.locator('#calendarItemVisibilityPolicy')).toBeDisabled();
 await expect(page.locator('#calendarItemMinBookingAmountMode')).toBeDisabled();
 await page.locator('#calendarItemBookingPartyMode').selectOption('exact');
 await page.locator('#calendarItemBookingPartySize').fill('2');
 await page.locator('#saveCalendarItemButton').click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('已儲存授權範圍內的條件');
 expect(data.calls.filter(x=>x.action==='admin.calendar-items.rules.save').map(x=>x.payload)).toEqual([{
  calendarItemId:'calendar-scope-1',expectedUpdatedAt:version,rules:{minBookingPartySize:2,maxBookingPartySize:2},
 }]);
 expect(data.calls.filter(x=>x.action==='admin.calendar-items.save'||x.action==='admin.event-tickets.rules.save')).toHaveLength(0);
 expect(data.calendarItems[0]).toMatchObject({title:'指定活動條件',status:'active',minBookingPartySize:2,maxBookingPartySize:2});
});

test('AC-OPERATOR-LISTED-012: activity editor uses the scoped service options for both rules',async({page},info)=>{
 const data=host.sessions.get(info.testId);
 data.features={membership:true,events:false,calendar:true,booking:false,points:false};
 data.operatorCapabilities={memberRecords:true,offerRules:{events:{full:false,groups:[]},calendar:{full:false,groups:['services','amount']}}};
 data.calendarItems.push({calendarItemId:'calendar-scope-services',itemType:'event',title:'授權活動項目',description:'活動說明',
  status:'active',startsOn:today(),endsOn:today(),updatedAt:version,allowedTierKeys:['general'],visibilityPolicy:'eligible_only',
  requiredServiceIds:[],requiredServiceGroups:[],requiredServiceMatchMode:'any',minBookingAmountMode:'none',
  minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0});
 await page.reload();
 await expect(page.locator('#bookingTab')).toBeHidden();
 await page.locator('#calendarTab').click();
 await page.getByRole('button',{name:'編輯會員活動：授權活動項目',exact:true}).click();
 await page.locator('#calendarItemRequiredServiceIds input[value="service-1"]').check();
 await page.locator('#calendarItemMinBookingAmountMode').selectOption('selected_services');
 await page.locator('#calendarItemMinBookingAmount').fill('500');
 await page.locator('#calendarItemMinBookingServiceIds input[value="service-2"]').check();
 await expect(page.locator('#calendarItemBookingPartyMode')).toBeDisabled();
 await page.locator('#saveCalendarItemButton').click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('已儲存授權範圍內的條件');
 expect(data.calls.filter(x=>x.action==='admin.calendar-items.rules.save').map(x=>x.payload.rules)).toEqual([{
   requiredServiceIds:['service-1'],requiredServiceGroups:[],requiredServiceMatchMode:'any',
   minBookingAmountMode:'selected_services',minBookingAmount:500,minBookingServiceIds:['service-2'],
 }]);
});
