'use strict';
const {test,expect} = require('playwright/test');
const path = require('node:path');
const root = path.resolve(__dirname,'../..');
const site = 'https://member-offers.test';
const bootstrap = 'user.event.bootstrap';
const activities = 'user.event.member-activities';
const choose = (page,name) => page.getByRole('tab',{name,exact:true});
const calls = page => page.evaluate(() => fixture.actions);

async function open(page,options = {}) {
  const errors = [], assets = new Set();
  page.on('pageerror',error => errors.push(error.message));
  // Serve the real entry (including its original CSP, script order and native
  // ticket controls). Replace only the login, tenant and transport boundaries.
  await page.route('**/*',route => {
    const url = new URL(route.request().url());
    if (url.origin !== site) return route.abort();
    const file = url.pathname === '/event/' ? '/event/index.html' : url.pathname;
    if (['/member-system.js','/business-context.js'].includes(file))
      return route.fulfill({contentType:'text/javascript',body:''});
    if (file === '/functions/v1/event-ticket-extension-api' &&
        route.request().postDataJSON().operation === 'member.today-usable')
      return route.fulfill({json:{ok:true,data:{todayUsableCount:1,maxTicketsPerDay:2}}});
    if (!/^\/[a-z0-9/-]+\.(?:css|js|html)$/.test(file)) return route.abort();
    assets.add(file);
    return route.fulfill({path:path.join(root,file)});
  });
  await page.addInitScript(({calendar=true,capability=true,hold=false,fail=false}) => {
    const config = {business:'shop-a',supabaseUrl:location.origin,grantedFeatures:{events:true,calendar,membership:true}};
    const idToken = 'synthetic-event-session';
    const f = window.fixture = {actions:[],hold,fail,config};
    window.BusinessContext = {
      slug:config.business, generation:1, allows:key => config.grantedFeatures[key] === true
    };
    const profile = {lineUserId:'synthetic-user',memberCode:'QA-1',displayName:'測試會員',status:'active',tierKey:'general',profileComplete:true};
    const offer = (id,title,history) => ({
      ticket:{eventTicketId:id,title,ticketType:'coupon',description:'票券內容'},
      claim:{claimId:'claim-'+id,eventTicketId:id,status:history ? 'used' : 'available',
        ...(history ? {usedAt:'2026-01-07T05:00:00Z',ticketTitle:title,ticketDescription:'核銷時的內容'} : {})},
      history,tierEligible:true,availability:history ? 'used' : 'active',canClaim:false,canUse:false,eligibleBookings:[]
    });
    const item = {calendarItemId:'only-activity',title:'本月會員體驗',itemType:'event',
      description:'平日體驗說明',startsOn:'2031-05-01',endsOn:'2031-05-31',
      usageConditionLabels:['指定服務滿三百元'],locked:false,lockReason:''};
    window.MemberSystem = {
      loadConfig:async () => config,
      signIn:async (c,surface) => c === config && surface === 'event' ? idToken : null,
      getSession:surface => surface === 'event' ? {config,idToken} : null,
      bindDialogKeyboard(){}, subscribeRealtime(){},
      async request(c,surface,token,action) {
        if (surface !== 'event' || c !== config || token !== idToken) {
          f.actions.push('wrong session');
          throw Error('Wrong event session');
        }
        f.actions.push(action);
        if (action === 'user.event.bootstrap') return {
          profile,offers:[offer('A','已領取體驗券',false)],usedTickets:[offer('B','歷史折抵券',true)],
          usedTicketCount:1,bookingSelections:[],...(capability ? {memberActivitiesAvailable:true} : {})
        };
        if (action !== 'user.event.member-activities') throw Error('Unexpected action ' + action);
        if (f.hold) await new Promise(resolve => {f.release=resolve;});
        if (f.fail) throw new TypeError('offline');
        return {items:[
          {...item,endsOn:'2031-05-10'},
          {...item,startsOn:'2031-05-12'},
          {...item,calendarItemId:'locked',title:'進階體驗',locked:true,lockReason:'須達金級會員',
            description:'未解鎖的說明',usageConditionLabels:['未解鎖的條件']}
        ]};
      }
    };
  },options);
  await page.goto(site+'/event/?business=shop-a');
  await expect(page.locator('#eventView')).toBeVisible();
  await expect(page.locator('#eventList .event-ticket')).toContainText('已領取體驗券');
  await expect(page.locator('#usedTicketHistory')).toBeVisible();
  expect(await calls(page)).toEqual([bootstrap]);
  return {assets,errors};
}

for (const width of [320,1280]) test('AC-449-event-01 original ticket page loads activities on demand at '+width+'px',async ({page}) => {
  await page.setViewportSize({width,height:800});
  await page.emulateMedia({colorScheme:width===320?'dark':'light'});
  const {assets,errors} = await open(page);
  const tickets = choose(page,'優惠券');
  await expect(tickets).toHaveAttribute('aria-selected','true');
  await page.locator('#usedTicketHistoryDisclosure summary').click();
  await expect(page.locator('#usedTicketList')).toContainText('歷史折抵券');
  await choose(page,'會員活動').click();
  const panel = page.getByRole('tabpanel',{name:'會員活動'});
  for (const text of ['本月會員體驗','平日體驗說明','指定服務滿三百元','進階體驗','須達金級會員'])
    await expect(panel).toContainText(text);
  const active = panel.getByRole('article').filter({hasText:'本月會員體驗'});
  await expect(active).toHaveCount(1);
  await expect(active).toContainText('2031-05-01 至 2031-05-10');
  await expect(active).toContainText('2031-05-12 至 2031-05-31');
  await expect(panel).not.toContainText('未解鎖的');
  await expect(page.locator('#eventList')).toBeHidden();
  await expect(page.locator('#usedTicketHistory')).toBeHidden();
  await expect(panel).not.toContainText('已領取體驗券');
  await expect(panel).not.toContainText('歷史折抵券');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await tickets.click();
  await expect(page.locator('#eventList .event-ticket')).toBeVisible();
  await expect(page.locator('#usedTicketHistory')).toBeVisible();
  await expect(page.locator('#usedTicketList')).toContainText('歷史折抵券');
  await expect(panel).toBeHidden();
  for (const file of ['/event/app.js','/member/offer-entry.js','/member/offer-entry.css','/event/activity-tab.js'])
    expect(assets.has(file),file).toBe(true);
  expect(await calls(page)).toEqual([bootstrap,activities]);
  expect(errors).toEqual([]);
});

test('AC-449-event-02 losing calendar access during a read restores tickets and discards the response',async ({page}) => {
  const {errors} = await open(page,{hold:true});
  await choose(page,'會員活動').click();
  await expect.poll(() => calls(page)).toEqual([bootstrap,activities]);
  await page.evaluate(() => {
    const features = fixture.config.grantedFeatures = {events:true,calendar:false,membership:true};
    dispatchEvent(new CustomEvent('business:features-changed',{detail:{features}}));
  });
  await expect(page.getByRole('tablist',{name:'優惠券與活動'})).toHaveCount(0);
  await expect(page.locator('#eventList .event-ticket')).toBeVisible();
  await page.evaluate(() => fixture.release());
  await expect(page.locator('#eventView')).not.toContainText('本月會員體驗');
  await expect(page.locator('#usedTicketHistory')).toBeVisible();
  await page.evaluate(() => {
    const features = fixture.config.grantedFeatures = {events:true,calendar:true,membership:true};
    dispatchEvent(new CustomEvent('business:features-changed',{detail:{features}}));
  });
  await expect(choose(page,'會員活動')).toHaveCount(0);
  expect(await calls(page)).toEqual([bootstrap,activities]);
  await page.evaluate(() => MemberClientQaHooks.refresh());
  await expect(choose(page,'會員活動')).toBeVisible();
  expect(await calls(page)).toEqual([bootstrap,activities,bootstrap]);
  expect(errors).toEqual([]);
});

for (const disabled of ['calendar','capability']) test('AC-449-event-03 no extra read without '+disabled,async ({page}) => {
  const {errors} = await open(page,{[disabled]:false});
  await expect(page.getByRole('tablist',{name:'優惠券與活動'})).toHaveCount(0);
  await expect(choose(page,'會員活動')).toHaveCount(0);
  await page.locator('#usedTicketHistoryDisclosure summary').click();
  await page.locator('#usedTicketList .event-history-button').click();
  await expect(page.locator('#ticketModalTitle')).toContainText('歷史折抵券');
  await page.locator('#closeTicketModal').click();
  expect(await calls(page)).toEqual([bootstrap]);
  expect(errors).toEqual([]);
});

test('AC-449-event-04 disconnected activity read retries only the member activity list',async ({page}) => {
  const {errors} = await open(page,{fail:true});
  await choose(page,'會員活動').click();
  const panel = page.getByRole('tabpanel',{name:'會員活動'});
  await expect(panel.getByRole('status')).toContainText('無法載入會員活動');
  await page.evaluate(() => {fixture.fail=false;});
  await panel.getByRole('button',{name:'重新載入'}).click();
  await expect(panel).toContainText('本月會員體驗');
  expect(await calls(page)).toEqual([bootstrap,activities,activities]);
  expect(errors).toEqual([]);
});
