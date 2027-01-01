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
  await page.addInitScript(({calendar=true,capability=true,hold=false,fail=false,bookings=[],empty=false,tiers=true}) => {
    const config = {business:'shop-a',supabaseUrl:location.origin,grantedFeatures:{events:true,calendar,membership:true,booking:bookings.length > 0}};
    if (!tiers) config.membershipTierEnabled=false;
    const idToken = 'synthetic-event-session';
    const f = window.fixture = {actions:[],hold,fail,config};
    window.BusinessContext = {
      slug:config.business, generation:1, allows:key => config.grantedFeatures[key] === true
    };
    const profile = {lineUserId:'synthetic-user',memberCode:'QA-1',displayName:'測試會員',status:'active',tierKey:'general',profileComplete:true};
    const offer = (id,title,history) => ({
      ticket:{eventTicketId:id,title,ticketType:'coupon',description:'票券內容',
        ...(!history && bookings.length ? {minBookingAmount:300,minBookingAmountMode:'total'} : {})},
      claim:{claimId:'claim-'+id,eventTicketId:id,status:history ? 'used' : 'available',
        ...(history ? {usedAt:'2026-01-07T05:00:00Z',ticketTitle:title,ticketDescription:'核銷時的內容'} : {})},
      history,tierEligible:true,availability:history ? 'used' : 'active',canClaim:false,canUse:false,eligibleBookings:history ? [] : bookings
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
          profile,offers:empty?[]:[offer('A','已領取體驗券',false)],usedTickets:empty?[]:[offer('B','歷史折抵券',true)],
          usedTicketCount:empty?0:1,bookingSelections:[],...(capability ? {memberActivitiesAvailable:true} : {})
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
  if (options.empty) {
    await expect(page.locator('#emptyView')).toBeVisible();
    await expect(page.locator('#usedTicketHistory')).toBeHidden();
  } else {
    await expect(page.locator('#eventList .event-ticket')).toContainText('已領取體驗券');
    await expect(page.locator('#usedTicketHistory')).toBeVisible();
  }
  expect(await calls(page)).toEqual([bootstrap]);
  return {assets,errors};
}

for (const tab of ['優惠券','會員活動','無券']) test('AC961-449 original offer tabs in practice / '+tab,async ({page}) => {
  const empty=tab==='無券', fromActivities=tab==='會員活動';
  await page.setViewportSize({width:fromActivities?1280:320,height:800});
  const {errors}=await open(page,{empty,tiers:false});
  const tickets=choose(page,'優惠券'), calendar=choose(page,'會員活動');
  const original=fromActivities?calendar:tickets, other=fromActivities?tickets:calendar;
  if (fromActivities) await calendar.click();
  const launch=page.locator('#openMemberTour');
  await launch.click();
  const help=page.locator('#nativePagePracticeNotice');
  await expect(help).toBeVisible();
  if (empty) {
    await expect(help).toContainText('目前沒有票券');
    await expect(help).not.toContainText('結束教學後');
    await expect(calendar).toHaveAttribute('data-native-practice-target','true');
  } else {
    await expect(help).toContainText('結束教學後');
    await expect(help).toContainText(fromActivities?'優惠券':'會員活動');
  }
  await original.focus();
  await page.keyboard.press(fromActivities?'ArrowLeft':'ArrowRight');
  if (empty) {
    await other.focus();
    await expect(other).toBeFocused();
    await page.keyboard.press('Enter');
  } else {
    await other.focus();
    await expect(other).not.toBeFocused();
  }
  await other.click();
  await expect(empty?other:original).toHaveAttribute('aria-selected','true');
  if (empty||fromActivities) {
    const panel=page.getByRole('tabpanel',{name:'會員活動'});
    await expect(panel).toContainText('本月會員體驗');
    await expect(panel).toHaveAttribute('data-native-practice-target','true');
    await expect(page.locator('#nativePracticeStep')).toBeVisible();
    await expect(page.locator('#eventList [data-native-practice-target]')).toHaveCount(0);
  }
  expect(await calls(page)).toEqual(empty||fromActivities?[bootstrap,activities]:[bootstrap]);
  await help.getByRole('button',{name:'結束教學'}).click();
  await expect(page.locator('[data-native-practice-target]')).toHaveCount(0);
  await expect(launch).toBeFocused();
  if (!empty) await other.click();
  await expect(other).toHaveAttribute('aria-selected','true');
  expect(await calls(page)).toEqual([bootstrap,activities]);
  expect(errors).toEqual([]);
});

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

for (const modal of ['closed','open']) test('AC-449-event-05 event revocation forgets a booking choice with the dialog '+modal,async ({page}) => {
  const bookings = [
    {bookingId:'first',bookingDate:'2031-05-01',startTime:'09:00'},
    {bookingId:'second',bookingDate:'2031-05-02',startTime:'11:00'}
  ];
  const {errors} = await open(page,{bookings});
  const bind = page.locator('#eventList [data-ticket-action="bind-booking"]');
  const choice = page.locator('#ticketModal [data-ticket-booking-choice] select');
  const setEvents = events => page.evaluate(events => {
    const features = fixture.config.grantedFeatures;
    features.events = events;
    dispatchEvent(new CustomEvent('business:features-changed',{detail:{features}}));
  },events);
  await bind.click();
  await choice.selectOption('second');
  await page.locator('#closeTicketModal').click();
  await bind.click();
  await expect(choice).toHaveValue('second');
  await expect(page.locator('#ticketModalAction')).toBeEnabled();
  if (modal === 'closed') await page.locator('#closeTicketModal').click();
  await setEvents(false);
  await expect(page.locator('#ticketModal')).toBeHidden();
  await expect(page.locator('#eventList')).toBeHidden();
  await setEvents(true);
  await page.evaluate(() => MemberClientQaHooks.refresh());
  await bind.click();
  await expect(choice).toBeVisible();
  expect(await choice.inputValue()).toBe('');
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
  await page.locator('#closeTicketModal').click();
  await page.locator('#usedTicketHistoryDisclosure summary').click();
  await expect(page.locator('#usedTicketList')).toContainText('歷史折抵券');
  expect(await calls(page)).toEqual([bootstrap,bootstrap]);
  expect(errors).toEqual([]);
});

async function openSyncedOffers(page,offers = []) {
  const api = 'https://fixture.supabase.co', business = 'shop-a';
  const features = {events:true,calendar:true,membership:true};
  const profile = {lineUserId:'synthetic-member',displayName:'測試會員',status:'active',tierKey:'general'};
  const item = {calendarItemId:'A',itemType:'event',title:'會員體驗',startsOn:'2031-05-01'};
  const reads = [], errors = [], changes = [], pending = {};
  const {syncRevision} = await import('../../supabase/functions/_shared/sync-revision.mjs');
  const db = {businessFeatures:features,from(table) {
    let scopes = [];
    return {
      select(){return this;}, eq(){return this;}, order(){return this;}, limit(){return this;},
      in(field,values){scopes = values;return this;},
      maybeSingle(){return {data:table === 'members' ? {status:'active'} : changes.findLast(row=>scopes.includes(row.scope))};}
    };
  }};
  page.on('pageerror',error => errors.push(error.message));
  await page.clock.install({time:new Date('2031-04-20T04:00:00Z')});
  // Keep the native MemberSystem, BusinessContext, polling and event page.
  await page.addInitScript(() => {
    window.liff = {init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>'synthetic'};
    window.probes = [];
    addEventListener('member-system:sync-metrics',e=>probes.push(e.detail.changed));
  });
  await page.route('**/*',async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === site) {
      if (url.pathname === '/config/config.json') return route.fulfill({json:{
        supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'synthetic'
      }});
      const file = url.pathname === '/event/' ? '/event/index.html' : url.pathname;
      if (!/^\/[a-z0-9/-]+\.(?:css|js|html)$/.test(file)) return route.abort();
      return route.fulfill({path:path.join(root,file)});
    }
    if (url.origin !== api) return route.abort();
    const {action,operation} = request.postDataJSON();
    const send = data => route.fulfill({json:{ok:true,data}});
    if (action === 'platform.business.public') {
      if (pending.public) return pending.public(route);
      return send({business,features,name:'QA',line:{eventLiffId:'2010787602-Event'}});
    }
    if (action === 'user.event.sync.status') {
      if (!features.events) return route.fulfill({status:403,json:{ok:false,error:{code:'FEATURE_DISABLED',message:'已停用'}}});
      return send(await syncRevision(db,'event',profile.lineUserId));
    }
    if (action === 'user.event.session.claim' || action?.startsWith('user.event.presence.')) return send({state:'claimed'});
    if (operation === 'member.today-usable') return send({todayUsableCount:0,maxTicketsPerDay:2});
    reads.push(action);
    if (pending[action]) await pending[action]();
    if (action === bootstrap) return send({profile,offers,usedTickets:[],bookingSelections:[],memberActivitiesAvailable:features.calendar});
    if (action === activities) return send({items:[item]});
    return route.abort();
  });
  await page.goto(site+'/event/?business='+business);
  const probes = () => page.evaluate(()=>window.probes);
  await expect.poll(probes).toEqual([true]);
  const advance = async (changed,ms = 30001) => {
    const prior = await probes();
    await page.clock.runFor(ms);
    await expect.poll(probes).toEqual([...prior,changed]);
  };
  expect(reads).toEqual([bootstrap,bootstrap]);
  await choose(page,'會員活動').click();
  const panel = page.getByRole('tabpanel',{name:'會員活動'});
  await expect(panel).toContainText('2031-05-01');
  return {advance,reads,errors,features,item,changes,panel,pending};
}

test('AC-449-event-06 merchant revisions refresh the visible activity list only while authorized',async ({page}) => {
  const {advance,reads,errors,features,item,changes,panel} = await openSyncedOffers(page);
  await advance(false);
  expect(reads).toEqual([bootstrap,bootstrap,activities]);
  item.startsOn = '2031-05-12';
  changes.push({scope:'calendar',id:2,created_at:'2031-04-20T04:00:30Z'});
  await advance(true);
  await expect(panel).toContainText('2031-05-12');
  await expect(panel).not.toContainText('2031-05-01');
  features.calendar = false;
  await advance(true);
  await expect(choose(page,'會員活動')).toHaveCount(0);
  await expect(page.locator('#eventView')).not.toContainText('2031-05-12');
  expect(reads).toEqual([bootstrap,bootstrap,activities,bootstrap,activities,bootstrap]);
  expect(errors).toEqual([]);
});

test('AC-449-event-07 restoring event access reauthorizes once even without a data change',async ({page}) => {
  const {advance,reads,errors,features} = await openSyncedOffers(page);
  features.events = false;
  await page.clock.runFor(30001);
  await expect.poll(()=>page.evaluate(()=>MemberSystem.getRealtimeStatus('event'))).toBe('CHANNEL_ERROR');
  await expect(page.locator('#eventView')).toBeHidden();
  await expect(choose(page,'會員活動')).toHaveCount(0);
  expect(reads).toEqual([bootstrap,bootstrap,activities]);
  features.events = true;
  await advance(true,60001); // The existing error backoff still applies.
  await expect(page.locator('#eventView')).toBeVisible();
  await expect(choose(page,'優惠券')).toHaveAttribute('aria-selected','true');
  await advance(false);
  expect(reads).toEqual([bootstrap,bootstrap,activities,bootstrap]);
  await choose(page,'會員活動').click();
  await expect(page.getByRole('tabpanel',{name:'會員活動'})).toContainText('2031-05-01');
  expect(reads).toEqual([bootstrap,bootstrap,activities,bootstrap,activities]);
  expect(errors).toEqual([]);
});

for (const failure of ['503','timeout']) test('AC-449-event-08 event denial clears choices and late reads before public refresh '+failure,async ({page}) => {
  const offer = {
    ticket:{eventTicketId:'A',ticketType:'coupon',title:'預約體驗券',description:'體驗',minBookingAmountMode:'total',minBookingAmount:300},
    claim:{claimId:'claim-A',eventTicketId:'A',status:'available'},
    tierEligible:true,availability:'active',canUse:false,canClaim:false,
    eligibleBookings:['first','second'].map((bookingId,i)=>({bookingId,bookingDate:'2031-05-0'+(i+1),startTime:'10:00'}))
  };
  const {features,reads,pending,errors,advance} = await openSyncedOffers(page,[offer]);
  const bind = page.locator('#eventList [data-ticket-action="bind-booking"]');
  const choice = page.locator('#ticketModal [data-ticket-booking-choice] select');
  const allowed = () => page.evaluate(()=>BusinessContext.allows('events'));
  const view = page.locator('#eventView');
  await choose(page,'優惠券').click();
  await bind.click();
  await choice.selectOption('second');
  if (failure === '503') {
    await page.locator('#closeTicketModal').click();
    pending[activities] = () => new Promise(resolve=>{ pending.releaseActivity = resolve; });
    await choose(page,'會員活動').click();
    await expect.poll(()=>Boolean(pending.releaseActivity)).toBe(true);
  }
  features.events = false;
  pending.public = route => { pending.lookup = route; };
  await page.evaluate(()=>dispatchEvent(new Event('online')));
  await page.clock.runFor(1);
  await expect.poll(()=>Boolean(pending.lookup)).toBe(true);
  // The signed denial is authoritative, even while tenant discovery is pending.
  expect(await allowed()).toBe(false);
  await expect(view).toBeHidden();
  await expect(page.locator('#ticketModal')).toBeHidden();
  await expect(choice).toHaveCount(0);
  pending.releaseActivity?.();
  if (failure === '503') await pending.lookup.fulfill({status:503,json:{ok:false}});
  else await page.clock.runFor(15001);
  await expect.poll(()=>page.evaluate(()=>MemberSystem.getRealtimeStatus('event'))).toBe('CHANNEL_ERROR');
  await expect(view).not.toContainText('2031-05-01');
  expect(await allowed()).toBe(false);
  delete pending.public;
  features.events = true;
  pending[bootstrap] = () => new Promise(resolve=>{ pending.releaseBootstrap = resolve; });
  await page.clock.runFor(60001);
  await expect.poll(()=>Boolean(pending.releaseBootstrap)).toBe(true);
  await expect(view).toBeHidden();
  expect(await allowed()).toBe(false);
  pending.releaseBootstrap();
  await expect(view).toBeVisible();
  await bind.click();
  await expect(choice).toHaveValue('');
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
  await advance(false);
  expect(reads).toEqual([bootstrap,bootstrap,activities,...(failure === '503' ? [activities] : []),bootstrap]);
  expect(errors).toEqual([]);
});
