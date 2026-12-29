const { test, expect } = require('playwright/test');
const { startFixture, fixture, version } = require('./admin-fixture.cjs');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

let host, server, base;
test.beforeAll(async () => {
  host = await startFixture();
  server = http.createServer((req,res) => {
    res.setHeader('Content-Type', req.url === '/benefits.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    res.end(req.url === '/benefits.js'
      ? fs.readFileSync(path.resolve(__dirname,'../../booking/booking-benefits.js'),'utf8')
      : '<!doctype html><html lang="zh-Hant"><body><section id="bookingBenefits"><p id="bookingBenefitsStatus" tabindex="-1"></p><button id="bookingBenefitsRetry"></button><div id="bookingBenefitsList"></div></section><script src="/benefits.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
  await host.close();
  await new Promise(resolve=>server.close(resolve));
});
async function openForm(page,testId) {
  await page.route('https://**', route => route.abort());
  await page.goto(host.base+'/admin/?run='+encodeURIComponent(testId));
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#eventsTab').click();
  await page.locator('#newEventTicketButton').click();
  await page.locator('#eventTicketTitle').fill('滿額預約活動券');
  await page.locator('#eventTicketDescription').fill('只在一般預約滿額使用');
  await page.locator('#eventTicketUsageMethod').fill('一般預約使用');
  await page.locator('#eventTicketUsageInstructions').fill('快照不受此金額限制');
  await page.locator('#eventTicketStatus').selectOption('active');
  // Confirm and assert the new irreversible distribution boundary. The browser's
  // default auto-dismissal must not accidentally turn a save test into a no-op.
  const issuanceConfirmations = [];
  page.on('dialog', dialog => {
    issuanceConfirmations.push(dialog.message());
    return dialog.accept();
  });
  return issuanceConfirmations;
}

for (const width of [390,1280]) {
  test('AC-007: admin setting survives save/reload at '+width+'px',async({page},info)=>{
    await page.setViewportSize({width,height:850});
    const issuanceConfirmations = await openForm(page,info.testId);
    const policy=page.locator('#eventTicketAllowTransfer');
    await expect(policy).toBeChecked();
    await policy.uncheck();
    const mode = page.locator('#eventTicketMinBookingAmountMode');
    await expect(mode).toHaveValue('none');
    await expect(page.locator('#eventTicketMinBookingAmountField')).toBeHidden();
    await mode.selectOption('selected_services');
    await page.locator('#eventTicketMinBookingAmount').fill('200');
    await expect(page.locator('#eventTicketMinBookingServicesField')).toBeVisible();
    await page.locator('#eventTicketMinBookingServiceIds input[value="service-2"]').check();
    await page.locator('#saveEventTicketButton').click();
    expect(issuanceConfirmations).toEqual([expect.stringContaining('只有成功使用／核銷才計入上限')]);
    await expect.poll(()=>host.sessions.get(info.testId).eventTickets.length).toBe(1);
    const ticket=host.sessions.get(info.testId).eventTickets[0];
    expect(ticket.allowTransfer).toBe(false);
    expect(ticket.minBookingAmountMode).toBe('selected_services');
    expect(ticket.minBookingAmount).toBe(200);
    expect(ticket.minBookingServiceIds).toEqual(['service-2']);
    await page.reload();
    await expect(page.locator('#adminView')).toBeVisible();
    await page.locator('#eventsTab').click();
    await page.locator('[data-event-ticket-id="'+ticket.eventTicketId+'"]').first().click();
    await expect(policy).not.toBeChecked();
    await expect(mode).toHaveValue('selected_services');
    await expect(page.locator('#eventTicketMinBookingAmount')).toHaveValue('200');
    await expect(page.locator('#eventTicketMinBookingServiceIds input[value="service-2"]')).toBeChecked();
    expect(host.sessions.get(info.testId).unexpected).toEqual([]);
  });
}
test('AC451: only regular coupons and lottery tickets expose the transfer control',async({page},info)=>{
  await openForm(page,info.testId);
  const type=page.locator('#eventTicketType');
  const policy=page.locator('#eventTicketAllowTransfer');
  await expect(policy).toBeVisible();
  expect((await policy.boundingBox()).width).toBeLessThanOrEqual(32);
  await expect(page.locator('.event-ticket-note')).not.toContainText('只影響新領取');
  await policy.uncheck();
  for(const option of ['referral','membership_join','fixed']){
    await type.selectOption(option);
    await expect(policy).toBeHidden();
  }
  await type.selectOption('lottery');
  await expect(policy).toBeVisible();
  await expect(policy).not.toBeChecked();
  expect(host.sessions.get(info.testId).eventTickets).toEqual([]);
});
test('AC-008: admin cannot silently lose minimum from stale server response',async({page},info)=>{
  const issuanceConfirmations = await openForm(page,info.testId);
  const session=host.sessions.get(info.testId);
  session.legacyTicketApiDropsAmount=true;
  await page.locator('#eventTicketMinBookingAmountMode').selectOption('total');
  await page.locator('#eventTicketMinBookingAmount').fill('800');
  await page.locator('#saveEventTicketButton').click();
  expect(issuanceConfirmations).toEqual([expect.stringContaining('只有成功使用／核銷才計入上限')]);
  await expect(page.locator('#eventTicketFormMessage')).toContainText('未能完整儲存最低預約金額');
  await expect(page.locator('#eventTicketMinBookingAmount')).toHaveValue('800');
  expect(session.calls.filter(x=>x.action==='admin.event-tickets.save')).toHaveLength(1);
});
for(const width of [390,1280]) {
  test('AC-009: general booking requires total or selected service price; selection invalidates when price falls at '+width,async({page})=>{
    await page.setViewportSize({width,height:800});
    await page.goto(base+'/');
    await page.evaluate(()=>{
      window.BookingSystem={bookingBenefits:async()=>({
        eventTicketMaxPerDay:0,pointTicketMaxPerRedemption:0,
        items:[
          {kind:'event',id:'total',title:'整筆滿300',selectionId:'CLAIM-TOTAL',selectable:true,
           minBookingAmountMode:'total',minBookingAmount:300,minBookingServiceIds:[],
           minBookingAmountLabel:'一般預約總金額滿 NT$300',conditionLabel:'一般預約總金額滿 NT$300'},
          {kind:'event',id:'selected',title:'指定項目滿200',selectionId:'CLAIM-SERVICE',selectable:true,
           minBookingAmountMode:'selected_services',minBookingAmount:200,minBookingServiceIds:['B'],
           minBookingAmountLabel:'一般預約指定項目 B 滿 NT$200',conditionLabel:'指定項目滿 NT$200'},
        ]})};
      window.BookingBenefits.start({},'test-token');
    });
    const rows = page.locator('#bookingBenefitsList .booking-benefit');
    const names = rows.locator('.booking-benefit-name');
    await expect(rows).toHaveCount(0, 'below both configured minimums');
    await page.evaluate(()=>window.BookingBenefits.setServiceContext([{serviceId:'A',amount:100},{serviceId:'B',amount:199}]));
    await expect(rows).toHaveCount(0);
    await page.evaluate(()=>window.BookingBenefits.setServiceContext([{serviceId:'A',amount:100},{serviceId:'B',amount:200}]));
    await expect(rows).toHaveCount(2);
    await expect(names).toHaveText(['整筆滿300','指定項目滿200']);
    await expect(rows.locator('.booking-benefit-amount-condition')).toHaveCount(0, 'long condition text stays out of compact modal');
    await expect(rows.locator('input[type="checkbox"]:enabled')).toHaveCount(2);
    await rows.locator('input[data-booking-benefit-id="CLAIM-SERVICE"]').check();
    expect(await page.evaluate(()=>window.BookingBenefits.selectionPayload())).toEqual([{kind:'event',id:'CLAIM-SERVICE'}]);
    await page.evaluate(()=>window.BookingBenefits.setServiceContext([{serviceId:'A',amount:300},{serviceId:'B',amount:199}]));
    await expect(rows).toHaveCount(1);
    await expect(names).toHaveText(['整筆滿300']);
    await expect(rows.locator('input[data-booking-benefit-id="CLAIM-TOTAL"]')).toBeEnabled();
    await expect(rows.locator('input[data-booking-benefit-id="CLAIM-SERVICE"]')).toHaveCount(0);
    expect(await page.evaluate(()=>window.BookingBenefits.selectionPayload())).toEqual([]);
  });
}

test('AC-OPERATOR-LISTED-007: mobile ticket rule editor sends only the permitted minimum amount',async({page},info)=>{
  const data=fixture();
  data.features={membership:true,events:true,calendar:true,booking:false};
  data.operatorCapabilities={memberRecords:false,offerRules:{events:{full:false,groups:['amount']},calendar:{full:false,groups:[]}}};
  data.eventTickets.push({eventTicketId:'rule-ticket-1',title:'授權票券',ticketType:'coupon',description:'條件說明',
    usageMethod:'一般預約',usageInstructions:'使用說明',status:'active',updatedAt:version,allowedTierKeys:['general'],
    visibilityPolicy:'eligible_only',requiredServiceIds:[],requiredServiceGroups:[],requiredServiceMatchMode:'any',
    minBookingAmountMode:'none',minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0,
    validityMode:'fixed',validityDays:null,startsOn:'',endsOn:'',quota:100});
  host.sessions.set(info.testId,data);
  await page.route('https://**', route => route.abort());
  await page.setViewportSize({width:390,height:850});
  await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
  await expect(page.locator('#adminView')).toBeVisible();
  await expect(page.locator('#memberUsageTab')).toBeHidden();
  await expect(page.locator('#memberTableBody').getByRole('button',{name:'會員 360'})).toHaveCount(0);
  await page.locator('#eventsTab').click();
  await expect(page.locator('#newEventTicketButton')).toBeDisabled();
  await page.locator('[data-event-ticket-id="rule-ticket-1"]').first().click();
  await expect(page.locator('#eventTicketTitle')).toBeDisabled();
  await expect(page.locator('#eventTicketStatus')).toBeDisabled();
  await expect(page.locator('#eventTicketAllowTransfer')).toBeDisabled();
  await expect(page.locator('#eventTicketBookingPartyMode')).toBeDisabled();
  await expect(page.locator('#deleteEventTicketButton')).toBeDisabled();
  await page.locator('#eventTicketMinBookingAmountMode').selectOption('total');
  await page.locator('#eventTicketMinBookingAmount').fill('600');
  await page.locator('#saveEventTicketButton').click();
  await expect(page.locator('#eventTicketFormMessage')).toContainText('已儲存授權範圍內的條件');
  expect(data.calls.filter(x=>x.action==='admin.event-tickets.rules.save').map(x=>x.payload)).toEqual([{
    eventTicketId:'rule-ticket-1',expectedUpdatedAt:version,
    rules:{minBookingAmountMode:'total',minBookingAmount:600,minBookingServiceIds:[]}}]);
  expect(data.calls.filter(x=>x.action==='admin.event-tickets.save')).toHaveLength(0);
  expect(data.eventTickets[0]).toMatchObject({title:'授權票券',status:'active',quota:100,minBookingAmount:600});
});

test('AC-OPERATOR-LISTED-011: scoped ticket service picker works without opening booking',async({page},info)=>{
  const data=fixture();
  data.features={membership:true,events:true,calendar:true,booking:false,points:false};
  data.operatorCapabilities={memberRecords:false,offerRules:{events:{full:false,groups:['services']},calendar:{full:false,groups:[]}}};
  data.eventTickets.push({eventTicketId:'rule-service-1',title:'授權服務票券',ticketType:'coupon',description:'條件說明',
    usageMethod:'一般預約',usageInstructions:'使用說明',status:'active',updatedAt:version,allowedTierKeys:['general'],
    visibilityPolicy:'eligible_only',requiredServiceIds:[],requiredServiceGroups:[],requiredServiceMatchMode:'any',
    minBookingAmountMode:'none',minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0,
    validityMode:'fixed',validityDays:null,startsOn:'',endsOn:'',quota:100});
  host.sessions.set(info.testId,data);
  await page.route('https://**',route=>route.abort());
  await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
  await expect(page.locator('#bookingTab')).toBeHidden();
  await page.locator('#eventsTab').click();
  await page.locator('[data-event-ticket-id="rule-service-1"]').first().click();
  await expect(page.locator('#eventTicketRequiredServiceIds').locator('xpath=ancestor::fieldset')).toHaveAttribute('data-business-allowed','true',{timeout:1200});
  await page.locator('#eventTicketRequiredServiceIds input[value="service-2"]').check();
  await expect(page.locator('#eventTicketMinBookingAmountMode')).toBeDisabled();
  await page.locator('#saveEventTicketButton').click();
  await expect(page.locator('#eventTicketFormMessage')).toContainText('已儲存授權範圍內的條件');
  expect(data.calls.filter(x=>x.action==='admin.event-tickets.rules.save').map(x=>x.payload.rules)).toEqual([
    {requiredServiceIds:['service-2'],requiredServiceGroups:[],requiredServiceMatchMode:'any'}
  ]);
});
