const {test,expect}=require('playwright/test');
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const root=path.resolve(__dirname,'../..');let server,base;
const fixture=`
window.liff={isLoggedIn:()=>true,getIDToken:()=>'fixture'};const originalTransport=window.BookingSystem.request.bind(window.BookingSystem);window.calls=[];window.fixtureCancelled=false;window.cancelCalls=0;window.MembershipProgress={render(){}};
Object.assign(window.BookingSystem,{loadConfig:async()=>({supabaseUrl:'https://booking-cancellation.supabase.co',supabasePublishableKey:'synthetic-fixture-key'}),signIn:async()=>'fixture',memberProfile:async()=>({lineUserId:'a'}),setBookingNotice:v=>{window.bookingNoticeValue=String(v||'');},formatDate:v=>v,subscribeRealtime:(_config,refresh)=>{window.fixturePolicyRefresh=refresh;return()=>{};},getSession:()=>({config:{},idToken:'fixture'}),addDays:(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),request:async(c,t,k,action,payload)=>{calls.push(action);
if(action==='user.booking.bootstrap'&&payload?.view==='day-history'&&payload.noShowHistoryOnly)return {historyDate:payload.bookingDate,cancellationMode:'unavailable',bookings:(window.fixturePastRows||[]).filter(b=>b.bookingDate===payload.bookingDate&&b.status==='no_show')};
if(action==='user.booking.no-show-history'){if(window.fixtureHistoryFailOnce){window.fixtureHistoryFailOnce=false;await new Promise((_resolve,reject)=>{window.fixtureRejectHistory=reject;});}return {noShowHistory:{records:window.fixtureMoreRows||[],more:false,nextCursor:null}};}
if(action==='user.booking.bootstrap')return {noShowHistory:window.fixtureNoShowHistory,serverNow:window.fixtureServerNow||'2026-10-30T00:00:00Z',today:'2026-10-30',bookingRestriction:window.fixtureNoShowPolicy||{restricted:false},settings:{minAdvanceDays:0,maxAdvanceDays:3,bookingNotice:'商家測試預約說明'},services:[],bookings:[
{bookingId:'today',bookingDate:'2026-10-30',status:'confirmed',startTime:'15:00',endTime:'16:00',startAt:'2026-10-30T15:00:00+08:00',endAt:'2026-10-30T16:00:00+08:00',items:[]},
...(window.fixtureMixedTones?[{bookingId:'waiting',bookingDate:'2026-10-30',status:'pending',startTime:'17:00',endTime:'17:30',startAt:'2026-10-30T17:00:00+08:00',items:[]}]:[]),
{bookingId:'tomorrow',bookingDate:'2026-10-31',status:'pending',startTime:'11:00',endTime:'12:00',items:[]},
...(window.fixtureNoShowRecords?[{bookingId:'elapsed',bookingDate:'2026-10-30',status:'confirmed',startTime:'07:00',endTime:'07:30',startAt:'2026-10-30T07:00:00+08:00',items:[]},{bookingId:'missed',bookingDate:'2026-10-30',status:window.fixtureRestored?'confirmed':'no_show',noShowAt:'2026-10-30T07:00:00+08:00',adminNote:'內部測試備註',startTime:'06:00',endTime:'06:30',startAt:'2026-10-30T06:00:00+08:00',items:[]}]:[]),
{bookingId:'old',bookingDate:'2026-09-02',status:'completed',startTime:'11:00',endTime:'12:00',items:[]},
{bookingId:'other',bookingDate:'2026-11-01',status:'confirmed',cancellationRequestedAt:'2026-10-30T11:00:00+08:00',startTime:'11:00',endTime:'12:00',items:[]},
{bookingId:'on-card-done',bookingDate:'2026-11-02',status:'completed',startTime:'11:00',endTime:'12:00',items:[]}].filter(b=>!(window.fixtureCancelled&&b.bookingId==='today'))};
if(action==='user.booking.receipt.list')return {bookings:[],submissions:[{receiptId:'today',createdAt:'2026-10-29T16:00:00Z',status:'bound'},{receiptId:'yesterday',createdAt:'2026-10-29T15:59:00Z',status:'bound'}]};return originalTransport(c,t,k,action,payload);}});`;
test.beforeAll(async()=>{server=http.createServer((req,res)=>{const u=new URL(req.url,'http://localhost');
if(u.pathname==='/booking/'){let html=fs.readFileSync(path.join(root,'booking/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');res.setHeader('Content-Type','text/html');res.end(html.replace('</body>','<script src="./common.js"></script><script src="/fixture.js"></script>'+['onsite-edit-policy.js','contact-phone.js','member-ui.js','app.js','booking-accessible.js','booking-receipt.js','calendar-flow.js','../dialog-accessibility.js'].map(f=>'<script src="'+f+'"></script>').join('')+'</body>'));return;}
if(u.pathname==='/booking/calendar-flow.js'){
  res.setHeader('Content-Type','application/javascript');
  // Exercise the same day dialog as a notification deep link after applying blocked-date policies.
  return res.end(fs.readFileSync(path.join(root,'booking/calendar-flow.js'),'utf8').replace(/\}\)\(\);\s*$/, 'window.__openDayFixture=(date)=>openDayModal(date);})();'));
}
if(u.pathname==='/fixture.js'){res.setHeader('Content-Type','application/javascript');res.end(fixture);return;}
const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',file.endsWith('.css')?'text/css':'application/javascript');fs.createReadStream(file).pipe(res);
});await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
test.beforeEach(async({page})=>{
  // Fixtures assert on October dates; keep browser time deterministic across
  // month boundaries without altering timers, server policy or expectations.
  await page.clock.setFixedTime(new Date('2026-10-30T04:00:00.000Z'));
  // The synthetic 15:00 booking remains in the future at 12:00 Taiwan time.
  await page.route('https://**',r=>r.abort());
  // CSP permits *.supabase.co, so the synthetic API route remains reachable in Chromium.
  // Model the trusted cancellation-mode API, not a UI-only feature toggle.
  // Unlisted remote requests remain blocked by the route above.
  await page.route('https://booking-cancellation.supabase.co/functions/v1/booking-calendar-api', route=>{
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'content-type,apikey'};
    if (route.request().method()==='OPTIONS') return route.fulfill({status:204,headers});
    const month=route.request().postDataJSON().month;
    return route.fulfill({headers,json:{ok:true,data:{holidays:[],recordDates:month==='2026-11'?['2026-11-03']:[]}}});
  });
  await page.route('https://booking-cancellation.supabase.co/functions/v1/booking-cancellation-api',async route=>{
    const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'content-type,apikey'};
    if(route.request().method()==='OPTIONS') return route.fulfill({status:204,headers:cors});
    const mode=new URL(page.url()).searchParams.get('cancellationMode')||'direct';
    const action=JSON.parse(route.request().postData()||'{}').action;
    if(action==='member.request') {
      const mismatched=new URL(page.url()).searchParams.get('oldAck')==='true';
      await page.evaluate(({mismatched})=>{window.cancelCalls++;if(!mismatched)window.fixtureCancelled=true;},{mismatched});
      return route.fulfill({headers:cors,json:{ok:true,data:{directCancelled:!mismatched,request:{bookingId:'today'}}}});
    }
    if(action!=='member.list') return route.fulfill({status:400,contentType:'application/json',headers:cors,body:JSON.stringify({ok:false,error:{code:'UNEXPECTED_ACTION'}})});
    return route.fulfill({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({ok:true,data:{cancellationMode:mode,requests:[]}})});
  });
});
for(const width of [320,390,1280])test('date records and guarded start at '+width+'px',async({page},info)=>{
const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewportSize({width,height:840});await page.goto(base+'/booking/');await expect(page.locator('#calendarGrid')).toBeVisible();await expect.poll(()=>page.evaluate(()=>window.bookingNoticeValue)).toBe('商家測試預約說明');await expect(page.locator('#bookingList')).toBeHidden();await expect(page.locator('#bookingSnapshotHistory')).toBeHidden();
const before=await page.evaluate(()=>calls.length);await page.locator('[data-date="2026-10-30"]').click();const modal=page.locator('#bookingDayModal');await expect(modal).toBeVisible();await expect(modal.locator('[data-booking-id]')).toHaveCount(1);await expect(modal.locator('[data-booking-id="today"]')).toBeVisible();await expect(modal.locator('[data-receipt-id]')).toHaveCount(0);await expect(modal.locator('details.booking-history-native')).not.toHaveAttribute('open');await expect(modal.locator('.member-booking-format-row').filter({hasText:/^時間：/})).toHaveText('時間：15:00');await expect(modal.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeVisible();await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeEnabled();await expect(modal.getByRole('button',{name:'申請取消',exact:true})).toHaveCount(0);expect(await page.evaluate(()=>calls.length)).toBe(before);
await page.keyboard.press('Escape');await expect(modal).toBeHidden();await expect(page.locator('[data-date="2026-10-30"]')).toBeFocused();await page.locator('[data-date="2026-10-31"]').click();await expect(modal.locator('[data-booking-id]')).toHaveCount(1);await expect(modal.locator('[data-booking-id="tomorrow"]')).toBeVisible();await expect(page.getByText('當天沒有快照紀錄')).toHaveCount(0);await page.locator('#startDayBookingButton').click();await expect(page.locator('#appointmentPanel')).toBeVisible();await expect(page.locator('#bookingDate')).toHaveValue('2026-10-31');await page.locator('#closeAppointmentButton').click();await expect(page.locator('#appointmentPanel')).toBeHidden();await expect(modal).toBeVisible();await expect(page.locator('#bookingDayTitle')).toContainText('2026-10-31');await expect(page.locator('#closeBookingDayButton')).toBeFocused();await page.locator('#closeBookingDayButton').click();await expect(modal).toBeHidden();await expect(page.locator('#bookingRecordDateDisclosure')).toHaveCount(0);await expect(page.locator('[data-record-date]')).toHaveCount(0);expect(await modal.locator('.booking-day-card').evaluate(e=>e.getBoundingClientRect().width<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath('day-records.png')});expect(errors).toEqual([]);
});
test('AC-ACTIVE-002: date cards show times only for pending and confirmed bookings, without a duplicate record badge', async ({page})=>{
  await page.goto(base+'/booking/');
  await expect(page.locator('[data-date="2026-10-30"] .calendar-booking-times small')).toHaveCount(1);
  await expect(page.locator('[data-date="2026-10-31"] .calendar-booking-times small')).toHaveCount(1);
  await expect(page.locator('#calendarGrid .calendar-record-label')).toHaveCount(0);
  await page.locator('#nextMonthButton').click();
  await expect(page.locator('[data-date="2026-11-01"]')).toBeVisible();
  await expect(page.locator('[data-date="2026-11-01"] .calendar-booking-times, [data-date="2026-11-02"] .calendar-booking-times')).toHaveCount(0);
});
test('trusted member direct cancellation is available without the old approval action',async({page})=>{
  await page.goto(base+'/booking/?cancellationMode=direct');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-30"]').click();
  const modal=page.locator('#bookingDayModal');
  await modal.locator('.booking-item-top').click();
  await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeVisible();
  await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeEnabled();
  await expect(modal.getByRole('button',{name:'申請取消',exact:true})).toHaveCount(0);
});

test('untrusted cancellation mode fails closed without exposing an enabled cancellation action',async({page})=>{
  await page.goto(base+'/booking/?cancellationMode=unknown');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-30"]').click();
  const modal=page.locator('#bookingDayModal');
  await modal.locator('.booking-item-top').click();
  await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeDisabled();
  await expect(modal.getByRole('button',{name:'申請取消',exact:true})).toHaveCount(0);
});

test('inactive booking link does not show a record, active link and snapshot mode still work', async ({page}) => {
  await page.goto(base+'/booking/?bookingId=old');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await expect(page.locator('#bookingDayModal')).toBeHidden();
  await expect(page.locator('[data-booking-id="old"]')).toHaveCount(0);
  await page.goto(base+'/booking/?bookingId=today');
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#bookingDayTitle')).toContainText('2026-10-30');
  await expect(page.locator('[data-booking-id="today"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('#bookingAccessibleToggle').click();
  await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#bookingAccessiblePanel')).toBeVisible();
  await expect(page.locator('[data-booking-standard]')).toBeHidden();
  await expect(page.locator('#calendarGrid')).toBeHidden();
  await page.locator('#bookingAccessibleToggle').click();
  await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','false');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-31"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','false');
});

test('member booking uses one reminder dropdown and waits for a selected slot', async ({page}) => {
  await page.goto(base + '/booking/');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-31"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  const reminder = page.locator('.booking-reminder-fieldset');
  await expect(reminder.getByRole('checkbox')).toHaveCount(0);
  const hours = reminder.getByRole('combobox', { name:'LINE 預約提醒', exact:true });
  await expect(hours).toBeEnabled();
  await expect(hours).toHaveValue('none');
  expect(await hours.locator('option').evaluateAll(nodes=>nodes.map(option=>option.value)))
    .toEqual(['none']);
  // No start time selected: no hour is asserted to be possible yet.
  await hours.selectOption({label:'不提醒'});
  await expect(hours).toHaveValue('none');
});

for (const width of [390, 1280]) test('phone-only date displays reference items, not an online form, at '+width+'px', async ({ page }) => {
  await page.setViewportSize({ width, height: 840 });
  await page.goto(base + '/booking/');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { today: '2026-10-30', settings: { minAdvanceDays: 2, maxAdvanceDays: 3, phoneBookingNumber: '06-1234567' } },
    }));
    window.dispatchEvent(new CustomEvent('booking:services-updated', {
      detail: { services: [{ serviceId: 'service-1', title: '舒緩服務', durationMinutes: 50, priceAmount: 700 }] },
    }));
  });
  await expect(page.locator('[data-date="2026-10-30"]')).toHaveCount(0);
  await page.evaluate(() => window.__openDayFixture('2026-10-30'));
  await expect(page.locator('#bookingPhoneServiceReference')).toBeVisible();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toBeHidden();
  await expect(page.locator('#bookingPhoneServiceList')).toContainText('舒緩服務');
  await expect(page.locator('#bookingPhoneServiceList')).toContainText('NT$700');
  await expect(page.locator('#bookingPhoneServiceList button')).toHaveCount(0);
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await expect(page.locator('#bookingPhoneDial')).toHaveAttribute('href', 'tel:061234567');
  await expect(page.locator('#bookingPhoneDial')).toHaveText('撥打店家電話：06-1234567');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:settings-updated', {
    detail: { settings: { phoneBookingNumber: '+886912345678' } },
  })));
  await expect(page.locator('#bookingPhoneDial')).toHaveAttribute('href', 'tel:+886912345678');
  await expect(page.locator('#bookingPhoneDial')).toHaveAccessibleName('撥打店家電話：0912345678');
  await expect(page.locator('#appointmentPanel')).toBeHidden();
});

for (const width of [390, 1280]) test('technician leave hides both footer booking buttons at '+width+'px', async ({ page }) => {
  await page.setViewportSize({ width, height: 840 });
  await page.route('https://booking-cancellation.supabase.co/functions/v1/booking-calendar-api', route =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ ok: true, data: {
        today: '2026-10-30',
        settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '06-1234567' },
        recordDates: ['2026-10-31'],
        holidays: [{ title: '技師休假', description: '當天休息', startsOn: '2026-10-31', endsOn: '2026-10-31' }],
      } }),
    })
  );
  await page.goto(base + '/booking/');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.evaluate(() => {
    window.liff = { isLoggedIn: () => true, getIDToken: () => 'fixture' };
    window.dispatchEvent(new Event('booking:view-shown'));
  });
  await expect(page.locator('[data-date="2026-10-31"]')).toHaveCount(0);
  await page.evaluate(() => window.__openDayFixture('2026-10-31'));
  await expect(page.locator('#bookingDayHolidayNotice')).toBeVisible();
  await expect(page.locator('#bookingDayHolidayNotice')).toContainText('技師休假提醒');
  await expect(page.locator('#bookingDayHolidayDetails')).toContainText('當天休息');
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
  await expect(page.locator('#bookingPhoneServiceReference')).toBeHidden();
  await expect(page.locator('#appointmentPanel')).toBeHidden();
});

for (const width of [390,1280]) test('out-of-range date hides online booking and ignores retired admin text at '+width+'px', async ({page}) => {
  await page.setViewportSize({width,height:840});
  await page.goto(base+'/booking/');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  const custom='線上預約尚未開放。\n請選其他日期 <script>not executable</script>';
  await page.evaluate(text=>window.dispatchEvent(new CustomEvent('booking:settings-updated',{detail:{today:'2026-10-30',settings:{minAdvanceDays:0,maxAdvanceDays:3,outOfRangeNotice:text}}})),custom);
  await expect(page.locator('[data-date="2026-10-29"]')).toHaveCount(0);
  await page.evaluate(() => window.__openDayFixture('2026-10-29'));
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  await page.locator('[data-date="2026-10-31"]').click();
  await expect(page.locator('#startDayBookingButton')).toBeVisible();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  await page.locator('#nextMonthButton').click();
  // 2026-11-02 is the inclusive three-day limit; Nov 3 is outside the merchant horizon.
  await page.locator('[data-date="2026-11-02"]').click();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  await expect(page.locator('[data-date="2026-11-03"]')).toHaveCount(0);
  await page.evaluate(() => window.__openDayFixture('2026-11-03'));
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toBeVisible();
  await expect(page.locator('#bookingDayOutOfRangeNotice')).toHaveText('此日期不在開放線上預約範圍，請選擇其他日期，或洽店家詢問。');
  await expect(page.locator('#bookingDayHolidayNotice')).toBeHidden();
});

test('old approval policy disables direct cancellation without offering a new approval request',async({page})=>{
  await page.goto(base+'/booking/?cancellationMode=approval');
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-30"]').click();
  const modal=page.locator('#bookingDayModal');
  await modal.locator('.booking-item-top').click();
  await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeDisabled();
  await expect(modal.getByRole('button',{name:'申請取消',exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>window.cancelCalls)).toBe(0);
});
for(const oldAck of [false,true])test('member confirms direct cancellation; old ack is not success: '+oldAck,async({page})=>{
  await page.goto(base+'/booking/?oldAck='+oldAck);
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('[data-date="2026-10-30"]').click();
  const modal=page.locator('#bookingDayModal');
  await modal.locator('.booking-item-top').click();
  const button=modal.getByRole('button',{name:'取消預約',exact:true});
  await expect(button).toBeEnabled();
  page.once('dialog',async dialog=>{expect(dialog.message()).toContain('立即取消預約');expect(dialog.message()).toContain('通知管理員');await dialog.dismiss();});
  await button.click();
  expect(await page.evaluate(()=>window.cancelCalls)).toBe(0);
  page.once('dialog',dialog=>dialog.accept());
  await button.click();
  if(oldAck){
    await expect(modal.locator('#bookingManagementStatus')).toContainText('請勿重複送出');
    await expect(button).toBeDisabled();
    await expect(modal.locator('[data-booking-id="today"]')).toBeVisible();
  }else{
    await expect(modal.locator('[data-booking-id="today"]')).toHaveCount(0);
    await expect(page.locator('[data-date="2026-10-30"] .calendar-booking-times small')).toHaveCount(0);
  }
  expect(await page.evaluate(()=>window.cancelCalls)).toBe(1);
});

for(const width of [320,390,1280])test('no-show policy is visible to unrestricted members and updates from the current merchant at '+width+'px',async({page})=>{
 await page.setViewportSize({width,height:840});
 await page.addInitScript(()=>{window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15},contactText:'legacy-private-contact'};});
 await page.goto(base+'/booking/');
 const policy=page.locator('#bookingNoShowPolicy');
 await expect(policy).toBeVisible();await expect(policy).toContainText('90 天內累計達 3 次爽約');await expect(policy).toContainText('預約寬限時間：15 分鐘。');await expect(policy).not.toContainText('可能被店家記為爽約');await expect(policy).toContainText('2 週');
 expect(await policy.evaluate(e=>e.previousElementSibling?.id)).toBe('bookingNotice');
 await expect(policy).not.toContainText('legacy-private-contact');await expect(page.locator('#bookingRestrictionNotice')).toHaveCount(0);
 expect(await policy.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
 await page.evaluate(()=>{window.fixtureNoShowPolicy.policy={enabled:true,thresholdCount:5,lookbackDays:30,durationCount:1,durationUnit:'months',graceMinutes:5};window.fixturePolicyRefresh();});
 await expect(policy).toContainText('30 天內累計達 5 次爽約');await expect(policy).toContainText('1 個月');await expect(policy).toContainText('預約寬限時間：5 分鐘。');await expect(policy).not.toContainText('可能被店家記為爽約');
 await page.evaluate(()=>{window.fixtureNoShowPolicy.policy.enabled=false;window.fixturePolicyRefresh();});
 await expect(policy).toHaveCount(0);
});

test('confirmed no-show and unreviewed overdue booking retain separate time rows and history',async({page})=>{
 await page.addInitScript(()=>{window.fixtureNoShowRecords=true;window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};});
 await page.goto(base+'/booking/');
 const card=page.locator('[data-date="2026-10-30"]');
 await expect(card.locator('.calendar-booking-times small')).toHaveText(['06:00–06:30 爽約','07:00–07:30 無法取消預約','15:00–16:00 確認預約']);
 await card.click();
 const modal=page.locator('#bookingDayModal'),elapsed=modal.locator('[data-booking-id="elapsed"]'),missed=modal.locator('[data-booking-id="missed"]');
 await expect(elapsed).toBeVisible();
 const badge=elapsed.locator('.booking-item-top .status-badge');await expect(badge).toHaveText('無法取消預約');
 expect(await badge.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color])).toEqual(await card.locator('[data-booking-time-status=uncancellable]').evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]));
 await elapsed.locator('.booking-item-top').click();await expect(badge).toBeVisible();
 await expect(elapsed.getByRole('button',{name:'取消預約',exact:true})).toHaveCount(0);
 await expect(missed).toContainText('爽約');await expect(missed).not.toContainText('內部測試備註');
 await expect(missed.getByRole('button',{name:'取消預約',exact:true})).toHaveCount(0);
 await page.keyboard.press('Escape');
 await page.evaluate(()=>{window.fixtureRestored=true;window.fixturePolicyRefresh();});
 await expect(card.locator('.calendar-booking-times small').first()).toHaveText('06:00–06:30 無法取消預約');
 await card.click();await expect(missed.locator('.booking-item-top .status-badge')).toHaveText('無法取消預約');
});

test('already-open member card switches at grace boundary without network polling',async({page})=>{
 await page.addInitScript(()=>{window.fixtureNoShowRecords=true;window.fixtureServerNow='2026-10-30T07:14:55+08:00';window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};});
 await page.goto(base+'/booking/');
 const card=page.locator('[data-date="2026-10-30"]');
 await expect(card.locator('.calendar-booking-times small')).toContainText(['06:00–06:30 爽約','07:00–07:30 確認預約','15:00–16:00 確認預約']);
 await card.click();
 const elapsed=page.locator('#bookingDayModal [data-booking-id="elapsed"]');
 await elapsed.locator('.booking-item-top').click();
 await expect(elapsed.getByRole('button',{name:'取消預約',exact:true})).toBeVisible();
 const before=await page.evaluate(()=>window.calls.filter(x=>x==='user.booking.bootstrap').length);
 await expect(card.locator('[data-booking-time-status="uncancellable"]')).toHaveText('07:00–07:30 無法取消預約',{timeout:10000});
 await expect(elapsed.locator('.booking-item-top .status-badge')).toHaveText('無法取消預約');
 await expect(elapsed.getByRole('button',{name:'取消預約',exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>window.calls.filter(x=>x==='user.booking.bootstrap').length)).toBe(before);
});

for(const width of [320,1280])test('restricted member sees reason and existing records only; release restores new booking '+width,async({page})=>{
 await page.setViewportSize({width,height:840});
 await page.addInitScript(()=>{window.fixtureNoShowPolicy={restricted:true,expiresAt:'2026-11-13T00:00:00Z',policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};});
 await page.goto(base+'/booking/');
 const notice=page.locator('#bookingRestrictionNotice');
 await expect(notice).toBeVisible();await expect(notice).toContainText('爽約次數已達限制');await expect(notice).toContainText('到期時間');
 await expect(page.locator('#bookingDateListTitle')).toHaveText('我的預約紀錄');
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(2);
 await expect(page.locator('#bookingDateTechnicianFilter')).toBeHidden();
 const record=page.locator('[data-date="2026-10-30"]');await record.click();
 const modal=page.locator('#bookingDayModal');await expect(modal.locator('#startDayBookingButton')).toBeHidden();
 await modal.locator('.booking-item-top').click();await expect(modal.getByRole('button',{name:'取消預約',exact:true})).toBeEnabled();
 await expect(modal.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 await page.keyboard.press('Escape');
 await page.evaluate(()=>{window.fixtureNoShowPolicy.restricted=false;window.fixturePolicyRefresh();});
 await expect(notice).toHaveCount(0);await expect(page.locator('#bookingDateListTitle')).toHaveText('可預約日期');
 await page.locator('[data-date="2026-10-30"]').click();await expect(page.locator('#startDayBookingButton')).toBeVisible();
});

for(const width of [320,390,768,1280])for(const theme of ['light','dark'])test('AC-60-ROUND4: restricted member notice uses readable danger colors '+width+' '+theme,async({page})=>{
 await page.setViewportSize({width,height:840});
 await page.addInitScript(()=>{window.fixtureNoShowPolicy={restricted:true,expiresAt:'2026-11-13T00:00:00Z',policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};});
 await page.goto(base+'/booking/');
 await page.evaluate(value=>document.documentElement.setAttribute('data-theme',value),theme);
 const notice=page.locator('#bookingRestrictionNotice');
 await expect(notice).toBeVisible();
 await expect(notice).toHaveAttribute('role','status');
 await expect(notice.locator('h3')).toHaveText('目前暫停線上預約');
 await expect(notice.locator('p')).toContainText('爽約次數已達限制');
 await expect(notice.locator('p')).toContainText('到期時間');
 await expect(notice.locator('p')).toContainText('既有預約與會員權益仍可查詢');
 const colors=await notice.evaluate(el=>{
  const s=getComputedStyle(el),root=getComputedStyle(document.documentElement);
  const toRgb=value=>{
    const str=value.trim();
    if(/^#[0-9a-f]{6}$/i.test(str))return str.slice(1).match(/../g).map(x=>parseInt(x,16));
    return str.match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number);
  };
  const lum=value=>toRgb(value).map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
  const ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  const r=el.getBoundingClientRect();
  const text=root.getPropertyValue('--theme-danger-text'),bg=root.getPropertyValue('--theme-danger-soft');
  return {text:toRgb(s.color),heading:toRgb(getComputedStyle(el.querySelector('h3')).color),
    detail:toRgb(getComputedStyle(el.querySelector('p')).color),border:toRgb(s.borderTopColor),
    background:toRgb(s.backgroundColor),expectedText:toRgb(text),expectedBackground:toRgb(bg),
    ratio:ratio(s.color,s.backgroundColor),borderRatio:ratio(s.borderTopColor,getComputedStyle(document.body).backgroundColor),
    left:r.left,right:r.right,viewport:innerWidth,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth};
 });
 expect(colors.text).toEqual(colors.expectedText);
 expect(colors.heading).toEqual(colors.expectedText);
 expect(colors.detail).toEqual(colors.expectedText);
 expect(colors.border).toEqual(colors.expectedText);
 expect(colors.background).toEqual(colors.expectedBackground);
 expect(colors.text[0]).toBeGreaterThan(colors.text[1]);
 expect(colors.background[0]).toBeGreaterThan(colors.background[1]);
 expect(colors.ratio).toBeGreaterThanOrEqual(4.5);
 expect(colors.borderRatio).toBeGreaterThanOrEqual(3);
 expect(colors.left).toBeGreaterThanOrEqual(-1);
 expect(colors.right).toBeLessThanOrEqual(colors.viewport+1);
 expect(colors.scrollWidth).toBeLessThanOrEqual(colors.clientWidth+1);
 await expect(page.locator('#bookingDateListTitle')).toHaveText('我的預約紀錄');
 await page.evaluate(()=>{window.fixtureNoShowPolicy.restricted=false;window.fixturePolicyRefresh();});
 await expect(notice).toHaveCount(0);
 await expect(page.locator('#bookingDateListTitle')).toHaveText('可預約日期');
});

test('active no-show restriction expires in already-open member page without another bootstrap',async({page})=>{
 await page.addInitScript(()=>{window.fixtureNoShowPolicy={restricted:true,expiresAt:'2026-10-30T00:00:06Z',policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};});
 await page.goto(base+'/booking/');
 const notice=page.locator('#bookingRestrictionNotice');await expect(notice).toBeVisible();
 const before=await page.evaluate(()=>calls.filter(x=>x==='user.booking.bootstrap').length);
 await expect(notice).toHaveCount(0,{timeout:10000});
 await expect(page.locator('#bookingDateListTitle')).toHaveText('可預約日期');
 expect(await page.evaluate(()=>calls.filter(x=>x==='user.booking.bootstrap').length)).toBe(before);
});


for(const width of [320,1280])test('past confirmed no-shows have separate date cards and midnight moves today without polling '+width,async({page})=>{
 await page.setViewportSize({width,height:840});
 await page.addInitScript(()=>{
  window.fixtureNoShowRecords=true;
  window.fixtureServerNow='2026-10-30T23:59:50+08:00';
  window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15}};
  const past={bookingId:'past-missed',bookingDate:'2026-10-28',status:'no_show',startTime:'08:00',endTime:'08:30',startAt:'2026-10-28T08:00:00+08:00',items:[]};
  const cross={...past,bookingId:'past-overnight',startTime:'01:00',endTime:'02:00',startAt:'2026-10-29T01:00:00+08:00',endAt:'2026-10-29T02:00:00+08:00'};
  const today={bookingId:'missed',bookingDate:'2026-10-30',status:'no_show',startTime:'06:00',endTime:'06:30',items:[]};
  window.fixturePastRows=[past,today,{...past,bookingId:'normal',status:'confirmed'}];
  window.fixtureNoShowHistory={records:[past,cross,today],more:true,nextCursor:{date:'2026-10-28',time:'08:00:00',id:'70000000-0000-4000-8000-000000000001'}};
  window.fixtureMoreRows=[{...past,bookingDate:'2026-09-01'}];
 });
 await page.goto(base+'/booking/');
 const history=page.locator('#bookingNoShowHistory'),today=page.locator('#calendarGrid [data-date="2026-10-30"]');
 await expect(history.locator('[data-no-show-date="2026-10-28"]')).toBeVisible();
 await expect(history.locator('[data-no-show-date="2026-10-28"] small')).toHaveText(['隔日 01:00–02:00（隔日結束） 爽約','08:00–08:30 爽約']);
 await require('./booking-tone.cjs').checkMemberStatus(history.locator('[data-no-show-date="2026-10-28"] small'),16);
 await expect(history.locator('[data-no-show-date="2026-10-30"]')).toHaveCount(0);
 await expect(today.locator('[data-booking-time-status=no_show]')).toBeVisible();
 expect(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await history.locator('[data-no-show-date="2026-10-28"]').click();
 const modal=page.locator('#bookingDayModal');await expect(modal.locator('[data-booking-id="past-missed"]')).toBeVisible();
 await expect(modal.locator('[data-booking-id="normal"]')).toHaveCount(0);
 await expect(modal.locator('#startDayBookingButton')).toBeHidden();
 await expect(modal.locator('#bookingSnapshotHistory')).toBeHidden();
 const footer=modal.locator('.booking-day-footer');
 await expect(modal).toHaveAttribute('data-no-show-history-only','');
 for(const theme of ['light','dark']){
   await page.evaluate(value=>document.documentElement.setAttribute('data-theme',value),theme);
   expect(await footer.evaluate(el=>el.getBoundingClientRect().height)).toBe(0);
   await expect(footer).toBeHidden();
   await expect(modal.locator('#closeBookingDayButton')).toBeVisible();
 }
 await page.keyboard.press('Escape');
 await history.getByRole('button',{name:'載入更多爽約紀錄'}).click();
 await expect(history.locator('[data-no-show-date="2026-09-01"]')).toBeVisible();
 await expect(history.locator('[data-no-show-date="2026-10-30"]')).toBeVisible({timeout:18000});
 await expect(today.locator('[data-booking-time-status=no_show]')).toHaveCount(0);
 await expect(today.locator('.calendar-booking-times small')).toContainText(['07:00–07:30 無法取消預約','15:00–16:00 無法取消預約']);
 // AC60-R5: the same dialog must restore all regular-day actions after history.
 await page.locator('#calendarGrid [data-date="2026-10-31"]').click();
 await expect(modal).not.toHaveAttribute('data-no-show-history-only','');
 await expect(footer).toBeVisible();
 await expect(footer.locator('#startDayBookingButton')).toBeVisible();
 await page.keyboard.press('Escape');
 await history.locator('[data-no-show-date="2026-10-28"]').click();
 await expect(modal.locator('[data-booking-id="past-missed"]')).toBeVisible();
 await expect(footer).toBeHidden();
 await modal.locator('#closeBookingDayButton').click();
 await expect(modal).toBeHidden();
 await expect(history.locator('[data-no-show-date="2026-10-28"]')).toBeFocused();
});


test('no-show pagination can be retried after browser visibility replaces the pending control',async({page})=>{
 await page.addInitScript(()=>{
  const past={bookingId:'past-missed',bookingDate:'2026-10-28',status:'no_show',startTime:'08:00',endTime:'08:30',items:[]};
  window.fixtureNoShowHistory={records:[past],more:true,nextCursor:{date:'2026-10-28',time:'08:00:00',id:'70000000-0000-4000-8000-000000000001'}};
  window.fixtureHistoryFailOnce=true;window.fixtureMoreRows=[{...past,bookingDate:'2026-09-01'}];
 });
 await page.goto(base+'/booking/');
 const more=page.getByRole('button',{name:'載入更多爽約紀錄'});await more.click();await expect(more).toBeDisabled();
 await expect.poll(()=>page.evaluate(()=>typeof window.fixtureRejectHistory)).toBe('function');
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await expect(more).toBeDisabled();
 await page.evaluate(()=>window.fixtureRejectHistory(new Error('synthetic disconnected')));
 await expect(page.locator('#bookingNoShowHistoryStatus')).toContainText('請再試一次');await expect(more).toBeEnabled();
 await more.click();await expect(page.locator('[data-no-show-date="2026-09-01"]')).toBeVisible();
});

test('AC456-TONE member calendar separates each booking, including an unreviewed overdue record',async({page})=>{
 const {checkTone,setTheme}=require('./booking-tone.cjs');
 await page.addInitScript(()=>{
  window.fixtureMixedTones=true;
  window.fixtureNoShowRecords=true;
  window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:1,durationUnit:'months',graceMinutes:15}};
 });
 await page.goto(base+'/booking/');
 const day=page.locator('[data-date="2026-10-30"]');
 await expect(day.locator('.calendar-booking-times small')).toHaveCount(4);
 await expect(day).not.toHaveAttribute('data-booking-tone',/.+/);
 await day.click();
 const row=id=>page.locator('#bookingDayModal [data-booking-id="'+id+'"]');
 const badge='.booking-item-top .status-badge';
 await expect(row('elapsed').locator(badge)).toHaveText('無法取消預約');
 for(const id of ['today','elapsed'])await expect(row(id)).not.toHaveAttribute('data-booking-tone',/.+/);
 for(const theme of ['light','dark']){
  await setTheme(page,theme);
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   for(const [id,tone] of [['waiting','pending'],['missed','no_show']]){
    const card=row(id);
    const checkDisclosure=async()=>{
      await checkTone(card,tone,badge,theme,width);
      // Both surfaces transition between themes. Wait for the border too.
      const summary=card.locator('.booking-history-summary');
      const colors=await summary.evaluate(el=>{
        const css=getComputedStyle(el);
        return {background:css.backgroundColor,border:css.borderTopColor,ink:css.color};
      });
      await expect(card).toHaveCSS('background-color',colors.background);
      await expect(card).toHaveCSS('border-top-color',colors.border);
      await expect(card.locator(badge)).toHaveCSS('color',colors.ink);
    };
    await checkDisclosure();
    await card.locator('.booking-item-top').click();
    await expect(card.locator('details.booking-history-native')).toHaveAttribute('open','');
    await checkDisclosure();
    await card.locator('.booking-item-top').click();
   }
  }
 }
});

test('AC456-KEYBOARD Tab reaches each same-day summary in both directions and restores the date',async({page})=>{
  await page.addInitScript(()=>{window.fixtureMixedTones=true;window.fixtureNoShowRecords=true;});
  await page.goto(base+'/booking/');
  const day=page.locator('[data-date="2026-10-30"]');
  await expect(day.locator('.calendar-booking-times small')).toHaveCount(4);
  const modal=page.locator('#bookingDayModal');
  const records=modal.locator('.booking-day-records');
  const close=modal.locator('#closeBookingDayButton');
  const start=modal.locator('#startDayBookingButton');
  const row=id=>modal.locator('[data-booking-id="'+id+'"]');
  const order=[close];
  for(const id of ['today','waiting','elapsed','missed']){
    if(id==='today'||id==='waiting')order.push(row(id).locator('.booking-actions button').first(),row(id).locator('.text-danger-button'));
    order.push(row(id).locator('details.booking-history-native > summary'));
  }
  order.push(start);
  for(const [width,theme] of [[320,'dark'],[390,'light']]){
    await page.setViewportSize({width,height:844});
    await require('./booking-tone.cjs').setTheme(page,theme);
    await day.click();
    await expect(close).toBeFocused();
    // AC456-AX-02: distinguish the disclosures even without their surrounding article text.
    for(const [id,time] of [['today','15:00'],['waiting','17:00'],['elapsed','07:00'],['missed','06:00']]){
      await expect(row(id).locator('details.booking-history-native > summary')).toHaveAccessibleName('展開預約詳細資料 2026-10-30 '+time);
    }
    // Firefox can tab to an overflowing region even when its default tabIndex is -1.
    expect(await records.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
    await expect(records).toHaveAttribute('tabindex','-1');
    for(const control of [...order.slice(1),close]){
      await page.keyboard.press('Tab');
      await expect(control).toBeFocused();
    }
    for(const control of [...order].reverse()){
      await page.keyboard.press('Shift+Tab');
      await expect(control).toBeFocused();
    }
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    const details=row('missed').locator('details.booking-history-native');
    await expect(details.locator('summary').first()).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(details).toHaveAttribute('open','');
    await expect(details.locator('summary').first()).toHaveAccessibleName('收合預約詳細資料 2026-10-30 06:00');
    await page.keyboard.press('Space');
    await expect(details).not.toHaveAttribute('open');
    await expect(details.locator('summary').first()).toHaveAccessibleName('展開預約詳細資料 2026-10-30 06:00');
    await page.keyboard.press('Escape');
    await expect(day).toBeFocused();
    expect(await page.evaluate(()=>window.cancelCalls)).toBe(0);
  }
});

for(const theme of ['light','dark'])test('AC515 date and day statuses wrap without losing the time or the controls '+theme,async({page})=>{
 const {checkMemberStatus}=require('./booking-tone.cjs');
 await page.addInitScript(mode=>{
  document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=mode);
  window.fixtureMixedTones=true;
  window.fixtureNoShowRecords=true;
  window.fixtureNoShowPolicy={restricted:false,policy:{enabled:true,thresholdCount:3,lookbackDays:90,durationCount:1,durationUnit:'months',graceMinutes:15}};
 },theme);
 await page.goto(base+'/booking/');
 // The shared fixture uses ISO dates. Render the same weekday suffix as the booking page.
 await page.addScriptTag({url:base+'/booking/booking-date-display.js'});
 const day=page.locator('[data-date="2026-10-30"]');
 const times=day.locator('.calendar-booking-times [data-booking-time-status]');
 const badges=page.locator('#bookingList .booking-item-top .status-badge');
 const widths=[[320,16],[330,16],[335,16],[336,16],[360,16],[390,16],[1280,16],[320,32]];
 const viewport=async(width,rootSize)=>{
  await page.setViewportSize({width,height:844});
  await page.evaluate(px=>document.documentElement.style.fontSize=px+'px',rootSize);
 };
 await expect(times).toHaveText(['06:00–06:30 爽約','07:00–07:30 無法取消預約','15:00–16:00 確認預約','17:00–17:30 待確認預約']);
 for(const [width,rootSize] of widths){
  await viewport(width,rootSize);
  await checkMemberStatus(times,rootSize);
 }
 await day.click();
 const statuses=['已確認','等待管理端確認','無法取消預約','爽約'];
 await expect(badges).toHaveText(statuses);
 const summaries=page.locator('#bookingList details.booking-history-native > summary');
 for(const [i,status] of statuses.entries())await expect(summaries.nth(i)).toHaveAccessibleDescription(status);
 const waiting=page.locator('#bookingList [data-booking-id="waiting"]');
 const details=waiting.locator('details.booking-history-native');
 const header=waiting.locator('.booking-item-top .member-booking-format-value');
 await expect(header).toHaveText(['2026/10/30（星期五）','17:00']);
 await expect(details.locator('summary')).toHaveAccessibleName('展開預約詳細資料 2026/10/30（星期五） 17:00');
 await expect(details).not.toHaveAttribute('open','');
 for(const [width,rootSize] of widths){
  await viewport(width,rootSize);
  await checkMemberStatus(badges,rootSize);
  // A readable status must not squeeze the corresponding date or start time.
  const lines=await header.evaluateAll(cells=>cells.map(cell=>{
   const range=document.createRange();range.selectNodeContents(cell);
   return new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size;
  }));
  expect(lines,theme+' '+width+'px at '+rootSize+'px root').toEqual([1,1]);
 }
 await details.locator('summary').focus();
 await page.keyboard.press('Enter');
 await expect(details).toHaveAttribute('open','');
 await expect(details.locator('summary')).toHaveAccessibleDescription('等待管理端確認');
 await expect(details.locator('summary')).toHaveAccessibleName('收合預約詳細資料 2026/10/30（星期五） 17:00');
 await checkMemberStatus(badges,32);
 await expect(waiting.locator('.booking-actions button').first()).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(day).toBeFocused();
});
