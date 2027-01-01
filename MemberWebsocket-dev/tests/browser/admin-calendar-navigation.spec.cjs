const { test, expect } = require('playwright/test');
const { startFixture } = require('./admin-fixture.cjs');
let host;
test.beforeAll(async () => { host = await startFixture(); });
test.afterAll(async () => { await host.close(); });

async function open(page, info, tab='calendarTab') {
  await page.goto(host.base + '/admin/?run=' + encodeURIComponent(info.testId));
  await expect(page.locator('#adminView')).toBeVisible();
  await page.locator('#' + tab).click();
}

test('AC-001/002: month picker crosses the year; day navigation returns to the selected month', async ({ page }, info) => {
  await page.setViewportSize({width:390,height:900});
  await open(page, info);
  const workspace = page.locator('#calendarPanel .admin-calendar');
  await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2026年12月');
  await workspace.locator('[data-calendar-month="2027-01-01"]').click();
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2027年1月');
  await page.locator('#adminCalendarGrid button[data-admin-calendar-date="2027-01-01"]').click();
  await expect(workspace.locator('[data-calendar-day-view]')).toBeVisible();
  await expect(page.locator('#calendarEditorModal')).toBeHidden();
  await expect(workspace.locator('[data-calendar-date-picker]')).toHaveValue('2027-01-01');
  await workspace.locator('[data-calendar-previous-day]').click();
  await expect(workspace.locator('[data-calendar-date-picker]')).toHaveValue('2026-12-31');
  await workspace.locator('[data-calendar-month-view]').click();
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2026年12月');
  await expect(page.locator('#adminCalendarGrid')).toBeVisible();
  await page.locator('#adminCalendarTodayButton').click();
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei'}).format(new Date()));
  await workspace.locator('[data-calendar-view-select]').selectOption('day');
  await expect(workspace.locator('[data-calendar-date-picker]')).toHaveValue(today);
  await workspace.locator('[data-calendar-date-picker]').fill('2027-01-02');
  await workspace.locator('[data-calendar-today]').click();
  await expect(workspace.locator('[data-calendar-date-picker]')).toHaveValue(today);
  expect(host.sessions.get(info.testId).calls.filter(call => /\.save$|\.create$/.test(call.action))).toHaveLength(0);
});

test('AC-003/004: activity and ticket ＋ menus preserve scope and chosen date; cancelling performs no write', async ({ page }, info) => {
  await open(page, info);
  for (const [tab, grid, attr, action, modal, input, type] of [
    ['calendarTab','adminCalendarGrid','admin-calendar-date','activity','calendarEditorModal','calendarItemStartsOn','event'],
    ['eventsTab','eventTicketCalendarGrid','ticket-calendar-date','ticket','eventTicketEditorModal','eventTicketStartsOn',null]
  ]) {
    await page.locator('#' + tab).click();
    const gridNode=page.locator('#'+grid);
    const workspace=gridNode.locator('..');
    const dateNode=gridNode.locator('button[data-'+attr+']').first();
    const date=await dateNode.getAttribute('data-'+attr);
    await dateNode.click();
    await workspace.locator('[data-calendar-add]').click();
    await expect(workspace.locator('[data-calendar-create]')).toHaveCount(1);
    await workspace.locator('[data-calendar-create="'+action+'"]').click();
    await expect(page.locator('#'+modal)).toBeVisible();
    await expect(page.locator('#'+input)).toHaveValue(date);
    if(type) await expect(page.locator('#calendarItemType')).toHaveValue(type);
    await page.locator('#'+modal+' .editor-modal-close').click();
    await expect(workspace.locator('[data-calendar-day-view]')).toBeVisible();
    await workspace.locator('[data-calendar-month-view]').click();
  }
  expect(host.sessions.get(info.testId).calls.filter(call => /\.save$|\.create$/.test(call.action))).toHaveLength(0);
});

test('AC-002/004: day timeline keeps overlapping, more-than-three and overnight bookings visible', async ({ page }, info) => {
  await open(page, info, 'bookingTab');
  const rows = [
    {bookingId:'night',bookingDate:'2026-12-31',startTime:'23:30',endTime:'01:10',memberDisplayName:'跨夜會員',status:'confirmed'},
    ...[1,2,3,4].map(n=>({bookingId:'day-'+n,bookingDate:'2027-01-01',startTime:'09:00',endTime:'10:00',memberDisplayName:'同時預約 '+n,status:'confirmed'})),
    {bookingId:'cancelled',bookingDate:'2027-01-01',startTime:'12:00',endTime:'13:00',memberDisplayName:'已取消不列出',status:'cancelled'}
  ];
  await page.evaluate(bookings => window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings}})),rows);
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2027-01');
  await page.locator('#bookingOverviewCalendarGrid button[data-booking-calendar-date="2027-01-01"]').click();
  await expect(workspace.locator('[data-calendar-day-view] [data-calendar-entry]')).toHaveCount(5);
  await expect(workspace.locator('[data-calendar-entry="night"]')).toContainText('前日');
  await expect(workspace.locator('[data-calendar-entry="night"]')).toContainText('01:10');
  await expect(workspace.locator('[data-calendar-day-view]')).not.toContainText('已取消不列出');
  await page.evaluate(bookings => window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings}})),rows.slice(0,2));
  await expect(workspace.locator('[data-calendar-day-view] [data-calendar-entry]')).toHaveCount(2);
  await expect(workspace.locator('[data-calendar-date-picker]')).toHaveValue('2027-01-01');
  await expect(workspace.locator('[data-calendar-add]')).toHaveCount(0);
});

test('AC-005: mobile gestures, keyboard focus and both themes remain usable at 320px', async ({ page }, info) => {
  await page.setViewportSize({width:320,height:780});
  await open(page, info);
  const workspace=page.locator('#calendarPanel .admin-calendar');
  await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
  const grid=page.locator('#adminCalendarGrid');
  const gesture=async (endX,endY,cancel=false)=>grid.evaluate((node,{endX,endY,cancel})=>{
    node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1,pointerType:'touch',isPrimary:true,clientX:250,clientY:100}));
    node.dispatchEvent(new PointerEvent(cancel?'pointercancel':'pointerup',{bubbles:true,pointerId:1,pointerType:'touch',isPrimary:true,clientX:endX,clientY:endY}));
  },{endX,endY,cancel});
  await gesture(245,240);
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2026年12月');
  await gesture(50,105,true);
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2026年12月');
  await gesture(50,105);
  await expect(page.locator('#adminCalendarMonthTitle')).toContainText('2027年1月');
  const clipped = await grid.locator('.admin-calendar-day-number').evaluateAll(numbers => numbers.filter(number => {
    const range=document.createRange(); range.selectNodeContents(number);
    const text=range.getBoundingClientRect(), cell=number.closest('.admin-calendar-day').getBoundingClientRect();
    return text.left < cell.left || text.right > cell.right;
  }).map(number=>number.textContent));
  expect(clipped, 'All date digits fit inside their own day tile').toEqual([]);
  const day=grid.locator('button[data-admin-calendar-date="2027-01-01"]');
  await day.focus();
  await page.keyboard.press('Enter');
  const add=workspace.locator('[data-calendar-add]');
  await add.click();
  await page.keyboard.press('Escape');
  await expect(workspace.locator('[data-calendar-create-menu]')).toBeHidden();
  await expect(add).toBeFocused();
  for(const theme of ['light','dark']) {
    await page.evaluate(value=>window.LumenTheme.set(value),theme);
    const colors=await workspace.locator('[data-calendar-day-view]').evaluate(node=>({fg:getComputedStyle(node).color,bg:getComputedStyle(node).backgroundColor}));
    expect(colors.fg).not.toBe(colors.bg);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }
});

test('AC-004: revoking booking access immediately removes cached day entries and ignores stale snapshots', async ({ page }, info) => {
  await open(page, info, 'bookingTab');
  const bookings=[{bookingId:'private-booking',bookingDate:'2026-12-04',startTime:'10:00',endTime:'11:00',memberDisplayName:'撤權後不得保留的預約',status:'confirmed'}];
  await page.evaluate(rows=>{
    window.BusinessWorkspace.apply({features:{membership:true,points:true,events:true,calendar:true,booking:true},business:{slug:'fixture',name:'QA'}});
    window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings:rows}}));
  },bookings);
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
  await page.locator('#bookingOverviewCalendarGrid button[data-booking-calendar-date="2026-12-04"]').click();
  await expect(workspace.locator('[data-calendar-entry="private-booking"]')).toBeVisible();
  await page.evaluate(()=>window.BusinessWorkspace.apply({features:{calendar:true,booking:false},business:{slug:'fixture',name:'QA'}}));
  await expect(page.locator('#bookingTab')).toBeHidden();
  await expect(page.locator('#bookingPanel')).toBeHidden();
  await expect(page.locator('#calendarTab')).toBeVisible();
  await expect(workspace.locator('[data-calendar-entry="private-booking"]')).toHaveCount(0);
  await expect(workspace.locator('[data-calendar-day-view]')).not.toContainText('撤權後不得保留的預約');
  await page.evaluate(rows=>window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings:rows}})),bookings);
  await expect(workspace.locator('[data-calendar-entry="private-booking"]')).toHaveCount(0);
  await expect(workspace.locator('[data-calendar-add],[data-calendar-create="holiday"]')).toHaveCount(0);
});

test('AC-001/005: native date keyboard edits retain focus and supported year bounds remain navigable', async ({ page }, info) => {
  await open(page, info);
  const workspace=page.locator('#calendarPanel .admin-calendar');
  await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
  await workspace.locator('[data-calendar-view-select]').selectOption('day');
  const date=workspace.locator('[data-calendar-date-picker]');
  await date.focus();
  await page.keyboard.press('ArrowUp');
  await expect(date).toBeFocused();
  await expect(workspace.locator('[data-calendar-day-view]')).toBeVisible();
  await date.fill('1000-01-01');
  await expect(date).toHaveValue('1000-01-01');
  await expect(workspace.locator('[data-calendar-previous-day]')).toBeDisabled();
  await workspace.locator('[data-calendar-month-view]').click();
  await expect(page.locator('#adminCalendarPreviousMonthButton')).toBeDisabled();
  await expect(page.locator('#adminCalendarGrid button[data-admin-calendar-date="1000-01-01"]')).toBeVisible();
  await workspace.locator('[data-calendar-month-picker]').fill('9999-12');
  await expect(page.locator('#adminCalendarNextMonthButton')).toBeDisabled();
  await page.locator('#adminCalendarGrid button[data-admin-calendar-date="9999-12-31"]').click();
  await expect(workspace.locator('[data-calendar-next-day]')).toBeDisabled();
});

async function openScopedTechnician(page, info) {
  await open(page, info, 'bookingTab');
  await page.evaluate(() => window.BusinessWorkspace.apply({
    business:{slug:'shop-a', name:'QA 試驗商家'},
    features:{membership:true,points:true,events:true,calendar:true,booking:true}
  }));
  await expect(page.locator('#bookingOverviewCalendarWorkspace')).toBeVisible();
  await page.locator('#technicianTab').click();
  await expect(page.locator('#technicianLeaveCalendarWorkspace')).toBeVisible();
}

test('AC-TECH-CAL: technician calendar displays all leave names read-only, with independent retry and stale-month protection', async ({page},info)=>{
  await page.setViewportSize({width:320,height:844});
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
  const reads=[];
  let releaseOld, confirmOld, releaseClosed;
  const old=new Promise(resolve=>{releaseOld=resolve;});
  const closed=new Promise(resolve=>{releaseClosed=resolve;});
  const oldServed=new Promise(resolve=>{confirmOld=resolve;});
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseUrl:");
    await route.fulfill({response,body});
  });
  await page.route(host.base+'/functions/v1/booking-admin-api',async route=>{
    const data=route.request().postDataJSON();
    if(data.action!=='admin.booking.technician-leave.calendar')return route.fallback();
    if(data.scope==='activity-exclusive')return route.fulfill({json:{ok:true,data:{scope:data.scope,technicianIds:[],technicianLeaves:[]}}});
    expect(data.business).toBe('shop-a');
    expect(data.idToken).toBe('local-fixture');
    expect(Object.keys(data).sort()).toEqual(['action','business','clientType','endDate','idToken','startDate']);
    reads.push(data.startDate);
    if(reads.length===1) {
      expect(data.startDate).toBe('2026-11-29');
      expect(data.endDate).toBe('2027-01-09');
      await old;
      await route.fulfill({json:{ok:true,data:{technicianLeaves:[{technicianId:'stale',displayName:'舊月份技師',startDate:'2027-01-02',endDate:'2027-01-02'}]}}});
      confirmOld();
      return;
    }
    expect(data.startDate).toBe('2026-12-27');
    expect(data.endDate).toBe('2027-02-06');
    if(reads.length===2)return route.fulfill({status:503,json:{ok:false,error:{message:'暫時無法載入'}}});
    if(reads.length===4)await closed;
    if(reads.length===8)return route.fulfill({status:403,json:{ok:false,error:{code:'TENANT_NOT_STARTED',message:'尚未開放'}}});
    if(reads.length===6)return route.fulfill({status:403,json:{ok:false,error:{code:'BUSINESS_FORBIDDEN',message:'無法確認授權'}}});
    return route.fulfill({json:{ok:true,data:{technicianLeaves:[
      {technicianId:'t-1',displayName:'小林',startDate:'2027-01-02',endDate:'2027-01-03',reason:'不得顯示的休假原因'},
      {technicianId:'t-1',displayName:'小林',startDate:'2027-01-02',endDate:'2027-01-02'},
      {technicianId:'t-2',displayName:'小美',startDate:'2027-01-02',endDate:'2027-01-02'},
      {technicianId:'t-3',displayName:'小陳',startDate:'2027-01-02',endDate:'2027-01-02'},
    ]}}});
  });
  try {
    await openScopedTechnician(page, info);
    const workspace=page.locator('#technicianLeaveCalendarWorkspace');
    await expect.poll(()=>reads.length).toBe(1);
    await workspace.locator('[data-calendar-month-picker]').fill('2027-01');
    await expect(page.locator('#technicianLeaveCalendarStatus')).toContainText('技師休假無法載入');
    const grid=page.locator('#technicianLeaveCalendarGrid');
    await expect(grid).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.locator('#technicianLeaveCalendarRefresh').click();
    const sat=grid.locator('article[data-technician-calendar-date="2027-01-02"]');
    await expect(sat.locator('[data-calendar-technician-leave]')).toHaveText('技師休假 · 小林技師休假 · 小美另有 1 位技師休假');
    await expect(grid.locator('article[data-technician-calendar-date="2027-01-03"] [data-calendar-technician-leave]')).toHaveText('技師休假 · 小林');
    releaseOld();await oldServed;
    await sat.locator('button[data-technician-calendar-date]').click();
    const names=workspace.locator('.calendar-technician-leave-names > li');
    await expect(names).toHaveText(['小林','小美','小陳']);
    await expect(workspace).not.toContainText('不得顯示的休假原因');
    await expect(workspace).not.toContainText('舊月份技師');
    await expect(workspace.locator('[data-calendar-add],[data-calendar-entry]')).toHaveCount(0);
    await expect(workspace.locator('.calendar-day-timeline')).toHaveCount(0);
    await expect(page.locator('#calendarEditorModal')).toBeHidden();
    await page.locator('#technicianLeaveCalendarRefresh').click();
    await expect.poll(()=>reads.length).toBe(4);
    await page.locator('#calendarTab').click();
    await expect(page.locator('#adminCalendarGrid')).not.toContainText('技師休假');
    const closedResponse=page.waitForResponse(response=>response.request().postDataJSON()?.action==='admin.booking.technician-leave.calendar');
    releaseClosed();await (await closedResponse).finished();
    await page.locator('#technicianTab').click();
    await expect.poll(()=>reads.length).toBe(5);
    await expect(names).toHaveText(['小林','小美','小陳']);
    await page.locator('#technicianLeaveCalendarRefresh').click();
    await expect(page.locator('#technicianLeaveCalendarStatus')).toContainText('技師休假無法載入');
    await expect(names).toHaveCount(0);
    expect(reads).toEqual(['2026-11-29','2026-12-27','2026-12-27','2026-12-27','2026-12-27','2026-12-27']);
    await page.locator('#technicianLeaveCalendarRefresh').click();
    await expect(names).toHaveText(['小林','小美','小陳']);
    await page.locator('#technicianLeaveCalendarRefresh').click();
    await expect(page.locator('#technicianLeaveCalendarStatus')).toContainText('技師休假無法載入');
    await expect(names).toHaveCount(0);
    expect(reads.length).toBe(8);
  } finally { releaseOld(); releaseClosed(); }
});

test('AC-TECH-CAL: returning to the technician calendar picks up leave saved in another session', async ({page},info)=>{
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
  let leaves=[], reads=0;
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseUrl:")});
  });
  await page.route(host.base+'/functions/v1/booking-admin-api',async route=>{
    const data=route.request().postDataJSON();
    if(data.action!=='admin.booking.technician-leave.calendar')return route.fallback();
    if(data.scope==='activity-exclusive')return route.fulfill({json:{ok:true,data:{scope:data.scope,technicianIds:[],technicianLeaves:[]}}});
    reads++;
    expect(data.business).toBe('shop-a');
    return route.fulfill({json:{ok:true,data:{technicianLeaves:leaves}}});
  });
  await openScopedTechnician(page, info);
  const status=page.locator('#technicianLeaveCalendarStatus');
  await expect(status).toContainText('沒有已儲存的技師休假');
  expect(reads).toBe(1);
  leaves=[{technicianId:'later',displayName:'休假技師',startDate:'2026-12-06',endDate:'2026-12-06'}];
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  const holiday=page.locator('#technicianLeaveCalendarGrid article[data-technician-calendar-date="2026-12-06"] [data-calendar-technician-leave]');
  await expect(holiday).toHaveText('技師休假 · 休假技師');
  expect(reads).toBe(2);
  // Without a paired primary, booking stays independent on the same date.
  await page.locator('#bookingTab').click();
  const booking=page.locator('#bookingOverviewCalendarWorkspace');
  await booking.locator('[data-calendar-month-picker]').fill('2026-12');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings:[
    {bookingId:'fixture-visible',bookingDate:'2026-12-06',startTime:'10:00',endTime:'11:00',memberDisplayName:'預約客人',status:'confirmed'}
  ]}})));
  await booking.locator('button[data-booking-calendar-date="2026-12-06"]').click();
  await expect(booking).toContainText('預約客人');
  await expect(booking.locator('[data-calendar-technician-leave],.calendar-technician-leave-names')).toHaveCount(0);
  await expect(booking).not.toContainText('休假技師');
  await page.locator('#technicianTab').click();
  await expect.poll(()=>reads).toBe(3);
  await expect(holiday).toBeVisible();
  await expect(page.locator('#technicianLeaveCalendarWorkspace')).not.toContainText('預約客人');
  await page.evaluate(() => window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'QA 試驗商家'},
    features:{calendar:true,booking:true,technician:false}
  }));
  await expect(page.locator('#technicianLeaveCalendarWorkspace')).toBeHidden();
  await expect(holiday).toHaveCount(0);
  await page.locator('#calendarTab').click();
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(reads).toBe(3);
});

for (const width of [320, 1280]) test('AC505 booking month and day show only this merchant’s activity-exclusive leave at ' + width + 'px', async ({page}, info) => {
  await page.setViewportSize({width,height:900});
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
  const date='2026-12-06';
  const leave=(number)=>({
    technicianId:'10000000-0000-4000-8000-0000000000'+number,
    displayName:number+'號技師',startDate:date,endDate:date,
  });
  const a=[leave('10'),leave('37')], other=leave('56'), b=leave('88');
  const reads=[];
  let active=a;
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseUrl:")
      .replace('subscribeRealtime:()=>()=>{}','subscribeRealtime:(c,r,fn)=>{if(r===\'admin\'&&fn.name===\'handleAdminRealtimeUpdate\')window.calendarChanged=fn;return ()=>{};}')});
  });
  await page.route(host.base+'/functions/v1/booking-admin-api',async route=>{
    const body=route.request().postDataJSON();
    if(body.action!=='admin.booking.technician-leave.calendar')return route.fallback();
    const ok=data=>route.fulfill({json:{ok:true,data}});
    if(!body.scope)return ok({technicianLeaves:[other,...a]});
    expect(body).not.toHaveProperty('technicianIds');
    expect(body.idToken).toBe('local-fixture');
    reads.push([body.business,body.scope]);
    if(body.scope!=='activity-exclusive')return ok({scope:'primary',technicianLeaves:[a[0]]});
    const rows=body.business==='shop-b'?[b]:active;
    return ok({scope:body.scope,technicianIds:rows.map(row=>row.technicianId),technicianLeaves:[...rows].reverse()});
  });
  await openScopedTechnician(page,info);
  await expect(page.locator('#technicianLeaveCalendarWorkspace')).toContainText(other.displayName);
  await page.locator('#bookingTab').click();
  const calendar=page.locator('#bookingOverviewCalendarWorkspace');
  const day=calendar.locator('article[data-booking-calendar-date="'+date+'"]');
  const markers=day.locator('[data-calendar-technician-leave] span');
  for(const theme of ['light','dark']){
    await page.evaluate(value=>window.LumenTheme.set(value),theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
    await expect(markers).toHaveText(a.map(row=>'活動專屬技師休假 · '+row.displayName));
    if(width===320) {
      await expect(markers).toHaveText(a.map(row=>'休假 '+row.displayName),{useInnerText:true});
      await expect(markers.first()).toHaveAccessibleName('活動專屬技師休假 · 10號技師');
      expect(await markers.first().evaluate(el=>el.offsetHeight)).toBeLessThan(100);
    }
    await expect(markers.last()).toBeVisible();
    await expect(calendar).not.toContainText(other.displayName);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await day.locator('button[data-booking-calendar-date]').click();
    await expect(calendar.locator('.calendar-technician-leave-day .calendar-time-label')).toHaveText('活動專屬技師休假');
    await expect(calendar.locator('.calendar-technician-leave-names li')).toHaveText(a.map(row=>row.displayName));
    await expect(calendar).not.toContainText(other.displayName);
    await calendar.locator('[data-calendar-month-view]').click();
  }
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(([business,scope])=>business==='shop-a'&&scope==='activity-exclusive')).toBe(true);
  // A confirmed suspension updates the same month without requiring tab navigation.
  active=[a[1]];
  const before=reads.length;
  await page.evaluate(context=>window.calendarChanged(context), width===320
    ? {clientType:'admin',reasons:['revision-changed'],eventTypes:[]}
    : {clientType:'admin',reasons:['realtime'],eventTypes:['booking.technician.availability.changed']});
  await expect(markers).toHaveText(['活動專屬技師休假 · 37號技師']);
  expect(reads).toHaveLength(before+1);
  // Reuse the same month and DOM so a cache keyed only by date cannot pass.
  const previousNames=await page.evaluate(()=>{
    const {config,idToken}=window.MemberSystem.getSession();
    config.business='shop-b';
    window.MemberAdminSession.establish(config,idToken);
    window.BusinessWorkspace.apply({business:{slug:'shop-b',name:'商家 B'},features:{membership:true,booking:true,technician:true}});
    const oldNames=document.querySelector('#bookingOverviewCalendarWorkspace').textContent;
    window.dispatchEvent(new Event('member-admin:booking-calendar-opened'));
    return oldNames;
  });
  expect(previousNames).not.toMatch(/10號技師|37號技師|56號技師/);
  await expect(markers).toHaveText(['活動專屬技師休假 · '+b.displayName]);
  expect(reads.at(-1)).toEqual(['shop-b','activity-exclusive']);
  await day.locator('button[data-booking-calendar-date]').click();
  await expect(calendar.locator('.calendar-technician-leave-names li')).toHaveText([b.displayName]);
  await expect(calendar).not.toContainText(/10號技師|37號技師|56號技師/);
});

test('booking calendar shows only the paired primary leave alongside bookings, never offers a holiday editor',async({page},info)=>{
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
  let fault=null;
  let faultReads=0;
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseUrl:")});
  });
  await page.route(host.base+'/functions/v1/booking-admin-api',async route=>{
    const data=route.request().postDataJSON();
    if(data.action!=='admin.booking.technician-leave.calendar')return route.fallback();
    if(data.scope!=='activity-exclusive')return route.fulfill({json:{ok:true,data:{technicianLeaves:[]}}});
    expect(data.business).toBe('shop-a');
    if(fault){
      faultReads++;
      if(fault.unavailable)return route.fulfill({status:503,json:{ok:false,error:{code:'UNAVAILABLE'}}});
      return route.fulfill({json:{ok:true,data:fault}});
    }
    const row={technicianId:'p',displayName:'王技師',startDate:'2026-12-06',endDate:'2026-12-06',reason:'不應顯示'};
    return route.fulfill({json:{ok:true,data:{scope:'primary',technicianLeaves:[row]}}});
  });
  await openScopedTechnician(page, info);
  await page.locator('#bookingTab').click();
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
  const day=workspace.locator('article[data-booking-calendar-date="2026-12-06"]');
  await expect(day.locator('[data-calendar-technician-leave]')).toHaveText('活動專屬技師休假 · 王技師');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings:[
    {bookingId:'qa-active-booking',bookingDate:'2026-12-06',startTime:'10:00',endTime:'11:00',memberDisplayName:'保留既有預約',status:'confirmed'}
  ]}})));
  await day.locator('button[data-booking-calendar-date]').click();
  await expect(workspace.locator('.calendar-technician-leave-names li')).toHaveText('王技師');
  await expect(workspace.locator('[data-calendar-entry="qa-active-booking"]')).toContainText('保留既有預約');
  await expect(workspace).not.toContainText('不應顯示');
  await expect(workspace.locator('[data-calendar-add],[data-calendar-create]')).toHaveCount(0);
  await expect(page.locator('#bookingStoreHolidayCreate')).toHaveCount(0);
  await expect(page.locator('#calendarEditorModal')).toBeHidden();
  await workspace.locator('[data-calendar-view-select]').selectOption('month');
  const id='10000000-0000-4000-8000-000000000010',other='10000000-0000-4000-8000-000000000099';
  const scope='activity-exclusive';
  for(const [index,reply] of [
    {}, {fullRoster:true}, {scope}, {scope,technicianIds:[other]}, {scope,technicianIds:['p']}, {unavailable:true},
  ].entries()){
    const month='2027-0'+(index+1), date=month+'-05';
    const row={technicianId:reply.technicianIds?.[0]==='p'?'p':id,displayName:'舊版回傳勿顯示',startDate:date,endDate:date};
    const technicianLeaves=reply.fullRoster?[row,{...row,technicianId:other,displayName:'整店名冊'}]:[row];
    fault=reply.fullRoster?{technicianLeaves}:{...reply,technicianLeaves};
    const response=page.waitForResponse(r=>r.url()===host.base+'/functions/v1/booking-admin-api' &&
      r.request().postDataJSON().action==='admin.booking.technician-leave.calendar' &&
      r.request().postDataJSON().scope===scope);
    await workspace.locator('[data-calendar-month-picker]').fill(month);
    await (await response).finished();
    await expect(workspace.locator('[data-calendar-technician-leave]')).toHaveCount(0);
    await workspace.locator('button[data-booking-calendar-date="'+date+'"]').click();
    await expect(workspace.locator('.calendar-technician-leave-names')).toHaveCount(0);
    await expect(workspace).not.toContainText(/舊版回傳勿顯示|整店名冊/);
    await workspace.locator('[data-calendar-month-view]').click();
    expect(faultReads).toBe(index+1);
  }
});

test('booking calendar reloads a discarded same-month request and refreshes when the tab is visible again', async ({page},info)=>{
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
  let reads=0, trackPrimary=false, displayName='王技師', finishHidden;
  const hiddenGate=new Promise(resolve=>{finishHidden=resolve;});
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseUrl:")});
  });
  const endpoint=host.base+'/functions/v1/booking-admin-api';
  await page.route(endpoint,async route=>{
    const data=route.request().postDataJSON();
    if(data.action!=='admin.booking.technician-leave.calendar')return route.fallback();
    if(data.scope!=='activity-exclusive')return route.fulfill({json:{ok:true,data:{technicianLeaves:[]}}});
    if(trackPrimary) reads++;
    if(trackPrimary && reads===1) await hiddenGate;
    return route.fulfill({json:{ok:true,data:{scope:'primary',technicianLeaves:[{
      technicianId:'p',displayName,startDate:'2026-12-06',endDate:'2026-12-06',
    }]}}});
  });
  await openScopedTechnician(page,info);
  trackPrimary=true;
  const primaryResponse=page.waitForResponse(r=>r.url()===endpoint &&
    r.request().postDataJSON()?.action==='admin.booking.technician-leave.calendar' && r.request().postDataJSON()?.scope==='activity-exclusive');
  await page.locator('#bookingTab').click();
  try {
    await expect.poll(()=>reads).toBe(1);
    await page.locator('#technicianTab').click();
    await expect(page.locator('#bookingPanel')).toBeHidden();
  } finally {
    finishHidden();
  }
  const response=await primaryResponse;
  await response.finished();
  await page.locator('#bookingTab').click();
  await expect.poll(()=>reads).toBe(2);
  const holiday=page.locator('#bookingOverviewCalendarGrid article[data-booking-calendar-date="2026-12-06"] [data-calendar-technician-leave]');
  await expect(holiday).toHaveText('活動專屬技師休假 · 王技師');
  expect(reads).toBe(2);
  displayName='陳技師';
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(holiday).toHaveText('活動專屬技師休假 · 陳技師');
  expect(reads).toBe(3);
});

test('AC-DAY-COPY-001: original booking calendar copies the complete authorized day, not its partial grid',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.fixtureCopiedDay=text;}}}));
 let dates=[];
 await page.route('**/functions/v1/booking-api',async route=>{
   const body=route.request().postDataJSON();
   if(body.action!=='admin.booking.calendar.day-copy')return route.fallback();
   dates.push(body.date);
   const bookings=body.date==='2026-12-07'?[{
     startAt:'2026-12-06 23:30',endAt:'2026-12-07 01:00',name:'測試先生',status:'confirmed',services:['身體'],
     technicianNames:['10'],partySize:1,phone:'+886 900 000 000',gender:'male',
     participants:[{position:1,gender:'male',services:['腳底60分'],technicianName:'10'}],
   },...[1,2,3,4,5].map(n=>({startAt:'2026-12-07 '+(8+n)+':00',endAt:'2026-12-07 '+(8+n)+':40',
     name:'測試會員 '+n,status:n===1?'pending':'confirmed',services:['腳底'], technicianNames:['技師 B'],partySize:2,
     participants:n===1?[{position:2,gender:'female',services:['肩頸40分'],technicianName:'06'},
       {position:1,gender:'male',services:['腳底30分'],technicianName:'11'}]:undefined}))]:[];
   for(const record of bookings){record.startAt=record.startAt.replace(/ (\d):/,' 0$1:');record.endAt=record.endAt.replace(/ (\d):/,' 0$1:');}
   await route.fulfill({json:{ok:true,data:{date:body.date,bookings}}});
 });
 await open(page,info,'bookingTab');
 const workspace=page.locator('#bookingOverviewCalendarWorkspace');
 await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
 await workspace.locator('[data-booking-calendar-date="2026-12-07"] button').first().click();
 const day=workspace.locator('[data-calendar-day-view]');
 const copy=day.getByRole('button',{name:'複製當日預約'});
 await expect(copy).toBeEnabled();
 await copy.click();
 const text=await page.evaluate(()=>window.fixtureCopiedDay);
 const separator='\n\n──────────\n\n';
 const records=text.split(separator);
 expect(text.match(/^──────────$/gm) ?? []).toHaveLength(5);
 expect(records.every(record=>record.startsWith('日期：') && !record.endsWith('\n'))).toBe(true);
 expect(records).toHaveLength(6);
 expect(records[0]).toBe([
   '日期：2026-12-06','時間：23:30','預約人：測試先生','電話：0900000000','預約人數：1 位','',
   '第一位預約','性別：男','預約項目：腳底60分','預約技師：10',
 ].join('\n'));
 expect(text).toContain('測試會員 5');
 expect(text).toContain('腳底');
 expect(records[1]).toContain([
   '第一位預約','性別：男','預約項目：腳底30分','預約技師：11','',
   '第二位預約','性別：女','預約項目：肩頸40分','預約技師：06',
 ].join('\n'));
 expect(dates).toEqual(['2026-12-07']);
 await workspace.locator('[data-calendar-next-day]').click();
 await expect(day.locator('[data-day-copy-status]')).toHaveText('這一天沒有可複製的預約。');
 await expect(copy).toBeDisabled();
 expect(dates).toEqual(['2026-12-07','2026-12-08']);
});

test('AC-DAY-COPY-002: switching day, wrong responses, revoked grant and manual copy preserve scope',async({page},info)=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('WebView refused clipboard');}}}));
 let release;
 const first=new Promise(resolve=>{release=resolve});
 const take=(name,date)=>[{startAt:date+' 09:00',endAt:date+' 09:40',name,status:'confirmed',services:['腳底'],technicianNames:[],partySize:1}];
 let reads=0;
 await page.route('**/functions/v1/booking-api',async route=>{
   const body=route.request().postDataJSON();
   if(body.action!=='admin.booking.calendar.day-copy')return route.fallback();
   if(body.date==='2026-12-07')await first;
   const date=body.date==='2026-12-08'&&++reads===1?'2026-12-09':body.date;
   await route.fulfill({json:{ok:true,data:{date,bookings:take(date==='2026-12-07'?'不該保留的前日預約':'僅限已選日',date)}}});
 });
 await open(page,info,'bookingTab');
 const workspace=page.locator('#bookingOverviewCalendarWorkspace');
 await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
 await workspace.locator('[data-booking-calendar-date="2026-12-07"] button').first().click();
 await workspace.locator('[data-calendar-next-day]').click();
 const day=workspace.locator('[data-calendar-day-view]');
 const copy=day.getByRole('button',{name:'複製當日預約'});
 await expect(day.locator('[data-day-copy-status]')).toContainText('無法完整讀取');
 await expect(copy).toBeDisabled();
 release();
 await day.getByRole('button',{name:'重新讀取'}).click();
 await expect(copy).toBeEnabled();
 await copy.click();
 const manual=day.getByRole('textbox',{name:'當日預約，可手動選取複製'});
 await expect(manual).toBeVisible();
 await expect(manual).toHaveValue(/僅限已選日/);
 await expect(manual).not.toHaveValue(/不該保留的前日/);
 await expect(manual).not.toHaveValue(/──────────/);
 await page.evaluate(()=>window.BusinessWorkspace.apply({features:{calendar:true,booking:false},business:{slug:'fixture',name:'QA'}}));
 await expect(manual).toBeHidden();
 await expect(page.locator('.calendar-day-copy-manual')).toHaveValue('');
 await expect(copy).toBeHidden();
});

test('AC-DAY-COPY-003: an open day discards stale copied text when booking data changes',async({page},info)=>{
 const date='2026-12-07';
 const slot={bookingId:'live-booking',bookingDate:date,startTime:'09:00',endTime:'10:00',
   status:'confirmed',memberDisplayName:'原預約',technicianName:'技師 A',updatedAt:'2026-12-07T00:00:00Z'};
 const snapshot=rows=>page.evaluate(bookings=>
   window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings}})),rows);
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.fixtureCopiedDay=text;}}}));
 let reads=0, startRefresh, releaseRefresh;
 const refreshing=new Promise(resolve=>{ startRefresh=resolve; });
 const held=new Promise(resolve=>{ releaseRefresh=resolve; });
 await page.route('**/functions/v1/booking-api',async route=>{
   const body=route.request().postDataJSON();
   if(body.action!=='admin.booking.calendar.day-copy')return route.fallback();
   const read=++reads;
   if(read===2){startRefresh();await held;}
   const name=read===1?'原預約':read===2?'已更新時段':'再次更新';
   const time=read===1?'09:00':read===2?'10:00':'11:00';
   await route.fulfill({json:{ok:true,data:{date:body.date,bookings:[{startAt:date+' '+time,endAt:date+' 13:00',
     name,status:'confirmed',services:['腳底'],technicianNames:['技師 A'],partySize:1}]}}});
 });
 await open(page,info,'bookingTab');
 const workspace=page.locator('#bookingOverviewCalendarWorkspace');
 await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
 await expect(page.locator('#bookingAdminSyncStatus')).toContainText('已同步');
 await snapshot([slot]);
 await workspace.locator('[data-booking-calendar-date="2026-12-07"] button').first().click();
 const copy=workspace.getByRole('button',{name:'複製當日預約'});
 await expect(copy).toBeEnabled();
 await snapshot([{...slot}]);
 await expect(copy).toBeEnabled();
 expect(reads).toBe(1);
 const edited={...slot,startTime:'10:00',endTime:'11:00',updatedAt:'2026-12-07T01:00:00Z'};
 await snapshot([edited]);
 await expect(copy).toBeDisabled({timeout:1800});
 await refreshing;
 await snapshot([{...edited,updatedAt:'2026-12-07T01:15:00Z'}]);
 await expect(copy).toBeEnabled();
 releaseRefresh();
 await copy.click();
 const text=await page.evaluate(()=>window.fixtureCopiedDay);
 expect(text).toContain('再次更新');
 expect(text).not.toMatch(/原預約|已更新時段/);
 expect(reads).toBe(3);
});

test('AC456-TONE booking calendar keeps pending color and label per item in month and day views', async({page}, info)=>{
  const {setTheme}=require('./booking-tone.cjs');
  await open(page,info,'bookingTab');
  const bookings=['pending','confirmed'].map((status,i)=>({
    bookingId:'tone-'+status,bookingDate:'2027-01-01',startTime:(10+i)+':00',endTime:(11+i)+':00',
    memberDisplayName:'同日會員',status
  }));
  await page.evaluate(bookings=>window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings}})),bookings);
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2027-01');
  for(const view of ['month','day']){
    if(view==='day') await workspace.locator('button[data-booking-calendar-date="2027-01-01"]').click();
    const key=view==='day'?'data-calendar-entry':'data-booking-calendar-id';
    const pending=workspace.locator('['+key+'="tone-pending"]');
    const confirmed=workspace.locator('['+key+'="tone-confirmed"]');
    await expect(pending).toBeVisible();
    await expect(pending).toContainText('待確認');
    await expect(pending).toHaveAccessibleName(/待確認/);
    await expect(confirmed).not.toHaveAttribute('data-booking-tone',/.+/);
    for(const [theme,color] of [['dark','rgb(43, 38, 23)'],['light','rgb(255, 244, 217)']]){
      await setTheme(page,theme);
      for(const width of [320,360,390,768,1280]){
        await page.setViewportSize({width,height:900});
        await expect(pending).toHaveCSS('background-color',color);
        if(view==='month'&&width<=390){
          // DOM text and aria-label can both be correct while the button shows only 待…
          const visible=await pending.evaluate(button=>{
            const label=document.createTreeWalker(button,NodeFilter.SHOW_TEXT).nextNode();
            if(!label?.data.startsWith('待確認'))return false;
            const range=document.createRange();
            range.setStart(label,0);
            range.setEnd(label,3);
            const box=button.getBoundingClientRect(), container=label.parentElement;
            const ellipsis=getComputedStyle(container).textOverflow==='ellipsis'&&container.scrollWidth>container.clientWidth;
            const lines=[...range.getClientRects()];
            return !ellipsis&&lines.length>0&&lines.every(r=>r.width>0&&r.left>=box.left-1&&r.right<=box.right+1
              &&r.top>=box.top-1&&r.bottom<=box.bottom+1);
          });
          expect(visible,theme+' '+width+'px should display the complete 待確認 label').toBe(true);
        }
        await expect(confirmed).not.toHaveCSS('background-color',color);
        await expect(workspace.locator('.admin-calendar-day[data-booking-tone]')).toHaveCount(0);
      }
    }
  }
});

test('retired cancellation application preserves the original active booking, not a cancellation marker or cancelled slot', async ({page}, info) => {
  await open(page, info, 'bookingTab');
  const rows = [
    {bookingId:'restored-pending',bookingDate:'2027-01-01',startTime:'09:00',endTime:'10:00',memberDisplayName:'原待確認預約',status:'pending',cancellationRequestedAt:null,cancellationReviewedAt:'2026-12-22T08:43:00Z'},
    {bookingId:'restored-confirmed',bookingDate:'2027-01-01',startTime:'11:00',endTime:'12:00',memberDisplayName:'原已確認預約',status:'confirmed',cancellationRequestedAt:null,cancellationReviewedAt:'2026-12-22T08:43:00Z'},
    {bookingId:'actual-cancelled',bookingDate:'2027-01-01',startTime:'13:00',endTime:'14:00',memberDisplayName:'實際已取消預約',status:'cancelled',cancelledAt:'2026-12-22T09:00:00Z',cancellationRequestedAt:'2026-12-22T09:00:00Z',cancellationReviewedAt:'2026-12-22T09:00:00Z'},
  ];
  await page.evaluate(bookings=>window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot',{detail:{bookings}})), rows);
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2027-01');
  await expect(workspace.locator('[data-booking-calendar-id="restored-pending"]')).toHaveClass(/status-pending/);
  await expect(workspace.locator('[data-booking-calendar-id="restored-confirmed"]')).toHaveClass(/status-confirmed/);
  await expect(workspace.locator('[data-booking-calendar-id="actual-cancelled"]')).toHaveCount(0);
  await workspace.locator('button[data-booking-calendar-date="2027-01-01"]').click();
  const day=workspace.locator('[data-calendar-day-view]');
  await expect(day.locator('[data-calendar-entry="restored-pending"]')).toContainText('待確認');
  await expect(day.locator('[data-calendar-entry="restored-confirmed"]')).toContainText('已確認');
  await expect(day).not.toContainText('取消申請');
  await expect(day.locator('[data-calendar-entry="actual-cancelled"]')).toHaveCount(0);
});

test('AC456-TONE ordinary admin calendar only excludes still-open cancellation requests from pending',async({page},info)=>{
  const model=require('./admin-fixture.cjs').fixture();
  host.sessions.set(info.testId,model);
  const requested='2026-12-19T11:20:00Z',reviewed='2026-12-19T12:00:00Z';
  model.bookings=['open','reviewed','confirmed'].map((bookingId,i)=>({
    bookingId,bookingDate:'2027-01-01',startTime:(10+i)+':00',endTime:(11+i)+':00',
    memberDisplayName:'測試會員',status:i===2?'confirmed':'pending',
    cancellationRequestedAt:requested,cancellationReviewedAt:i===0?null:reviewed,
    updatedAt:reviewed,createdAt:requested,items:[],benefits:[],
  }));
  await open(page,info,'bookingTab');
  await page.locator('#bookingAdminQueueSubtab').click();
  await expect(page.locator('#bookingAdminSyncStatus')).toContainText('已同步');
  const workspace=page.locator('#bookingOverviewCalendarWorkspace');
  await workspace.locator('[data-calendar-month-picker]').fill('2027-01');
  for(const view of ['month','day']){
    if(view==='day')await workspace.locator('button[data-booking-calendar-date="2027-01-01"]').click();
    const key=view==='day'?'data-calendar-entry':'data-booking-calendar-id';
    const row=id=>workspace.locator('['+key+'="'+id+'"]');
    for(const id of ['open','confirmed']){
      await expect(row(id)).toBeVisible();
      await expect(row(id)).not.toHaveAttribute('data-booking-tone',/.+/);
    }
    await expect(row('reviewed')).toHaveAttribute('data-booking-tone','pending');
    await expect(row('reviewed')).toContainText('待確認');
  }
  expect(model.calls.filter(c=>['admin.approve','admin.reject','admin.booking.status.update'].includes(c.action))).toHaveLength(0);
});
