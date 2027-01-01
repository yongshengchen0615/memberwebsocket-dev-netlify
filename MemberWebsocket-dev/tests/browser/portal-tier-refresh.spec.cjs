'use strict';
const {test, expect} = require('playwright/test');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const site = 'https://tier-fixture.test';
const api = 'https://fixture.supabase.co';
const tierRead = 'user.member.monthly-tier-benefits';
const line = {
  memberChannelId:'2010787602', memberLiffId:'2010787602-member', bookingLiffId:'2010787602-booking',
  pointsLiffId:'2010787602-points', eventLiffId:'2010787602-event', adminLiffId:'2010900000-admin'
};
const profile = {
  lineUserId:'U'+'1'.repeat(32), memberId:'synthetic-member', memberCode:'QA-1',
  status:'active', profileComplete:true, membershipRequired:false, displayName:'合成會員', tierKey:'general'
};
const card = {
  cardId:'QA-CARD', title:'QA card', availableStamps:5, status:'active', stamps:5,
  rewards:[{rewardDbId:'qa-reward', rewardTitle:'QA 票券', thresholdStamps:2, rewardType:'coupon'}]
};
const ticket = {
  ticketId:'qa-ticket', rewardId:'qa-reward', ticketTitle:'QA 票券', thresholdStamps:2,
  ticketType:'coupon', eligibleBookings:[{bookingId:'qa-confirmed'}], status:'available'
};
function dataFor(action, input) {
  const month = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
  const today = month+'-01', settings = {minAdvanceDays:0,maxAdvanceDays:25};
  switch (action) {
    case 'platform.business.public':
      return {business:'fixture-shop',name:'測試店',features:{booking:true,membership:true,points:true,events:true},line};
    case 'user.member.bootstrap': return {profile};
    case 'user.booking.bootstrap': return {today,settings,services:[],bookings:[],cancellationMode:'approval'};
    case 'user.booking.group.bootstrap': return {settings:{maxPartySize:2,requirePrimaryTechnician:false},technicians:[]};
    case 'user.booking.calendar':
      return {month:input.month,today,settings,earliestBookingDate:today,latestBookingDate:month+'-26',occupiedDates:[]};
    case 'user.pointcard.bootstrap': return {profile,cards:[card],cardDetails:{[card.cardId]:{card,tickets:[ticket]}}};
    case 'member.settings.get': return {maxTicketsPerRedemption:2};
    case 'points.transfer.options': return {cards:[{cardId:card.cardId,title:card.title,balance:5}]};
    case 'user.event.bootstrap':
      return {profile,offers:[{ticket:{eventTicketId:'EVENT-1',title:'QA',description:'demo',ticketType:'coupon'},
        claim:{claimId:'CLAIM-1',status:'available'},canUse:true,tierEligible:true,availability:'active',eligibleBookings:[]}]};
    case tierRead:
      return {month,tiers:['general','silver'].map(key=>({key,label:key,styleKey:'forest',offers:[],
        privileges:{activityBonusPercent:10,friendBookingBonusPercent:5,companionBookingBonusPercent:2}}))};
    default: return {};
  }
}

// Serve unchanged entry HTML and scripts. The real page binds the widget and starts its own adapters.
async function isolate(page, calls, release) {
  await page.route('**/*', async route=>{
    const request = route.request(), {origin,pathname} = new URL(request.url());
    if (origin === site) {
      if (pathname.endsWith('/config.json')) return route.fulfill({json:{
        supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'fixture',...line
      }});
      const file = path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
      if (!file.startsWith(root+path.sep)) return route.abort();
      return route.fulfill({path:file});
    }
    if (origin === 'https://static.line-scdn.net') return route.fulfill({contentType:'text/javascript',
      body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'fixture-token',getDecodedIDToken:()=>({name:'合成會員'})}"});
    if (origin !== api) return route.abort();
    if (request.method() !== 'POST') return route.fulfill({status:204});
    const input = request.postDataJSON(), action = input.action || input.operation;
    calls.push(action);
    if (action === tierRead && calls.filter(value=>value===tierRead).length === 2) {
      const status = await release;
      if (status === 503) return route.fulfill({status,json:{ok:false,error:{code:'API_UNAVAILABLE',message:'fixture'}}});
    }
    return route.fulfill({json:{ok:true,data:dataFor(action,input)}});
  });
}

function active(page, surface) {
  return page.evaluate(kind=>{
    const shared = window.NativePagePractice.active();
    if (kind === 'booking') return [window.NativeBookingPractice.active(),!!window.NativeBookingPractice.valid(),
      document.body.hasAttribute('data-native-booking-practice'),shared];
    if (kind === 'member') return [shared,window.MemberNativeProfilePractice.active(),window.MemberNativeFriendsPractice.active()];
    if (kind === 'points') return [shared,window.NativePointTransferPractice.active(),window.NativePointRedeemPractice.active()];
    return [shared,window.NativeEventTicketPractice.active()];
  },surface);
}

for (const surface of ['booking','member','points','event']) {
  test('AC-961 original '+surface+' adapters exit while tier refresh is pending', async({page})=>checkExit(page,'success'));
  test('AC-961 503 '+surface+' manual retry restores only the original tier', async({page})=>checkExit(page,'retry'));
  test('AC-961 503 '+surface+' restarting practice before retry discards the old selection', async({page})=>checkExit(page,'restart'));

  async function checkExit(page, scenario) {
    const calls = [], errors = [], tierResponses = [];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{
      const request = response.request();
      if (request.method() !== 'POST' || new URL(response.url()).origin !== api) return;
      const input = request.postDataJSON();
      if ((input.action || input.operation) === tierRead) tierResponses.push(response.status());
    });
    let finish;
    const release = new Promise(resolve=>{finish=resolve;});
    await isolate(page,calls,release);
    await page.setViewportSize({width:390,height:844});
    if (scenario==='retry') await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
    await page.goto(site+'/'+surface+'/?business=fixture-shop');
    const launch = page.locator('#openMemberTour');
    const notice = page.locator(surface==='booking'?'#nativeBookingPracticeNotice':'#nativePagePracticeNotice');
    await expect(launch).toBeVisible();
    if (surface==='booking') await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
    if (surface==='points') await expect(page.locator('#pointTransferButton')).toBeEnabled();
    const widget = page.locator('[data-member-monthly-tier-widget]');
    const silver = widget.locator('button[data-tier-key="silver"]');
    const details = widget.locator('details.member-monthly-privilege-explanation');
    const overview = widget.locator('[data-member-monthly-tier-overview]');
    const reload = widget.locator('[data-member-monthly-tier-reload]');
    const tabs = widget.locator('[data-member-monthly-tier-tabs] button');
    const opened = ()=>details.evaluateAll(nodes=>nodes.map(node=>node.open));
    await widget.locator(':scope > summary').click();
    await silver.click();
    await expect(silver).toHaveAttribute('aria-pressed','true');
    for (const i of [0,2]) await details.nth(i).locator('summary').click();
    expect(await opened()).toEqual([true,false,true]);
    const start = calls.length;
    await launch.click();
    await expect(notice).toBeVisible();
    const expected = surface==='booking'?[true,true,true,false]:surface==='event'?[true,true]:[true,true,true];
    expect(await active(page,surface)).toEqual(expected);
    const general = widget.locator('button[data-tier-key="general"]');
    if (surface!=='booking') {
      await expect(general).toHaveAttribute('data-native-practice-target','true');
      const hint=page.locator('#nativePracticeStep');
      await expect(hint).toBeVisible();
      expect(await hint.evaluate(el=>{
        const box=el.getBoundingClientRect();
        return box.left>=0 && box.right<=innerWidth && el.scrollWidth<=el.clientWidth;
      })).toBe(true);
    }
    if(surface==='booking')await page.locator('[data-booking-practice-path="tier"]').click();
    await general.click();
    await expect(general).toHaveAttribute('aria-pressed','true');
    await details.nth(1).locator('summary').click();
    expect(await opened()).toEqual([false,true,false]);
    try {
      await reload.click();
      await expect.poll(()=>calls.filter(value=>value===tierRead).length).toBe(2);
      await expect(overview).toHaveAttribute('aria-busy','true');
      await expect(reload).toBeDisabled();
      await expect(tabs).toHaveCount(0);
      await notice.getByRole('button',{name:'結束教學'}).click();
      await expect(notice).toHaveCount(0);
      await expect(page.locator('[data-native-practice-target],#nativePracticeStep')).toHaveCount(0);
      expect(await active(page,surface)).toEqual(expected.map(()=>false));
      await expect(overview).toHaveAttribute('aria-busy','true');
    } finally { finish(scenario==='success'?200:503); }
    await expect(overview).toHaveAttribute('aria-busy','false');
    await expect(launch).toBeFocused();
    expect(calls.slice(start)).toEqual([tierRead]);
    if (scenario==='success') {
      await expect(silver).toHaveAttribute('aria-pressed','true');
      expect(await opened()).toEqual([true,false,true]);
      expect(tierResponses).toEqual([200,200]);
      expect(errors).toEqual([]);
      return;
    }

    // An HTTP error has reached the widget. There are no live tabs to pick
    // until a user explicitly requests fresh data, including on re-entry.
    expect(tierResponses).toEqual([200,503]);
    await expect(widget.locator('[data-member-monthly-tier-status]')).toContainText('重試');
    await expect(tabs).toHaveCount(0);
    await expect(details).toHaveCount(0);
    await expect(reload).toBeEnabled();
    if (scenario==='restart') {
      await launch.click();
      await expect(notice).toBeVisible();
      if(surface==='booking')await page.locator('[data-booking-practice-path="tier"]').click();
      expect(await active(page,surface)).toEqual(expected);
      await expect(tabs).toHaveCount(0);
    }
    expect(calls.slice(start)).toEqual([tierRead]);
    await reload.click();
    await expect(silver).toBeVisible();
    await expect(overview).toHaveAttribute('aria-busy','false');
    const expectedTier = scenario==='restart'?'general':'silver';
    const current = widget.locator('[data-member-monthly-tier-tabs] button[aria-pressed="true"]');
    expect(tierResponses).toEqual([200,503,200]);
    expect(await current.getAttribute('data-tier-key')).toBe(expectedTier);
    expect(await opened()).toEqual([false,false,false]);
    if (scenario==='restart') {
      await notice.getByRole('button',{name:'結束教學'}).click();
      await expect(notice).toHaveCount(0);
      await expect(launch).toBeFocused();
      expect(await current.getAttribute('data-tier-key')).toBe('general');
      expect(await opened()).toEqual([false,false,false]);
    }
    expect(await active(page,surface)).toEqual(expected.map(()=>false));
    expect(calls.slice(start)).toEqual([tierRead,tierRead]);
    expect(errors).toEqual([]);
  }
}
