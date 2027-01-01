const {spotlight}=require('./native-spotlight.cjs');
const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const files = {
  '/ticket-booking-choice.js': 'ticket-booking-choice.js',
  '/ticket-live-location.js': 'ticket-live-location.js',
  '/event-original.css': 'event/styles.css',
  '/event-ticket-ui.css': 'event-ticket-ui.css',
  '/reservation-original.css': 'ticket-booking-selections.css',
  '/event-ticket-ui.js': 'event-ticket-ui.js',
  '/event-app.js': 'event/app.js',
  '/user-tour.js':'user-tour.js',
  '/user-practice.js':'user-practice.js',
  '/user-tour.css':'user-tour.css',
  '/monthly-tier-benefits.js':'member/monthly-tier-benefits.js',
  '/ticket-booking-selections.js': 'ticket-booking-selections.js',
  '/booking-benefits.js': 'booking/booking-benefits.js',
};
const eventStub = String.raw`
  window.__eventWrites = 0;
  window.__bindCalls = [];
  const existingMode = new URLSearchParams(location.search).get('mode') === 'existing';
  const nativeMode = new URLSearchParams(location.search).has('nativePractice');
  const eligibleId = 'f4b9e063-28dc-4e84-8a83-4e41781344c1';
  if(nativeMode){
    if(!new URLSearchParams(location.search).has('nativeEntry'))window.NativeEventTicketTutorialEnabled=true;window.__nativeCalls=[];window.__gpsCalls=0;
    Object.defineProperty(navigator,'geolocation',{value:{watchPosition(){window.__gpsCalls++;throw Error('No device GPS in practice');},getCurrentPosition(){window.__gpsCalls++;throw Error('No device GPS in practice');}}});
    const mk=(key,title,ticket={},offer={})=>({ticket:{eventTicketId:'EVENT-'+key,title,ticketType:'coupon',description:'練習券',...ticket},claim:{claimId:'CLAIM-'+key,status:'available'},canUse:true,tierEligible:true,availability:'active',eligibleBookings:[{bookingId:'no-booking'}],...offer});
    window.qaNativeOffers=[
      mk('TRANSFER','教學轉贈券'),
      mk('GPS','教學定位券',{ticketType:'lottery',requiresLocation:true,redemptionLocations:[{name:'練習地點',latitude:22,longitude:120,radiusMeters:100}],prizes:[{prizeTitle:'示例獎品'}]}),
      mk('BIND','教學綁定券',{minBookingAmountMode:'total',minBookingAmount:300},{eligibleBookings:[{bookingId:eligibleId,bookingDate:'2099-01-01',startTime:'10:00'}]}),
      mk('GUIDE','教學前往預約券',{minBookingAmountMode:'total',minBookingAmount:300},{canUse:false,eligibleBookings:[]}),
      mk('RESERVED','教學保留券',{}, {canUse:false,eligibleBookings:[],reservedForBooking:true,bookingSelections:[{bookingId:eligibleId,status:'pending',editable:true,bookingDate:'2099-01-01',startTime:'10:00'}],pendingSnapshot:{receiptId:'QA-EVENT-RECEIPT',updatedAt:'2026-12-26T00:00:00Z'},pendingSnapshots:[{receiptId:'QA-EVENT-RECEIPT',updatedAt:'2026-12-26T00:00:00Z'}]})
    ];
  }
  window.BusinessContext = {slug:'shop-a',allows:()=>true,allowsBenefit:()=>true};
  window.MembershipProgress = {render(){}};
  window.MemberSystem = {
    bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=> 'test-token',subscribeRealtime(_config,_surface,refresh){if(nativeMode)window.qaNativeRefresh=refresh;},
    request:async(_config,_kind,_token,action,payload)=>{
      if(nativeMode){if(action==='user.member.monthly-tier-benefits')return {month:'2026-12',tiers:[{key:'general',label:'一般會員',styleKey:'forest',offers:[]},{key:'silver',label:'銀級會員',styleKey:'lavender',offers:[]}]};if(action==='user.event.bootstrap')return {profile:{displayName:'QA會員',memberCode:'QA-SELF',lineUserId:'QA-EVENT-IDENTITY',profileComplete:true,tierKey:'general',status:'active'},usedTickets:[],bookingSelections:[],usedTicketCount:0,offers:structuredClone(qaNativeOffers)};window.__nativeCalls.push({action,payload});if(action==='member.friend.list')return {friends:[{memberCode:'QA-NORMAL-FRIEND',displayName:'QA正常好友',status:'accepted'}]};throw Error('隔離正常動作確認');}
      if(action==='user.event.booking-selections.detail')return {booking:{bookingId:eligibleId,status:'confirmed',editable:true,updatedAt:'2026-11-23T00:00:00Z',selections:[{kind:'points',id:'PT-OTHER',status:'pending'}]},options:{items:[{kind:'event',selectionId:'EC-GUIDED',selectable:true}]}};
      if(action==='user.event.booking-selections.update'){window.__bindCalls.push(payload);return {ok:true};}
      if(action==='user.event.bootstrap')return {profile:{displayName:'QA會員'},usedTickets:[],bookingSelections:[],offers:[{
        ticket:{eventTicketId:'EVENT-GUIDED',ticketType:'coupon',title:'限預約活動券',description:'預約後可使用',
          minBookingAmountMode:'total',minBookingAmount:300,
          minBookingAmountLabel:'一般預約滿 NT$300',startsOn:'2026-11-01',endsOn:'2026-12-31'},
        claim:{claimId:'EC-GUIDED',status:'available'},canClaim:false,canUse:existingMode,
        tierEligible:true,availability:'active',eligibleBookings:existingMode?[{bookingId:eligibleId,bookingDate:'2026-11-25',startTime:'10:00',title:'預約按摩'}]:[],
      }]};
      window.__eventWrites++;
      throw Error('Unexpected event mutation: '+action);
    },
  };
`;
const bookingStub = String.raw`
  window.__claimCalls=0;
  window.MemberUI = {pointCardStyleKey:()=>'',pointTicketDetails:()=>document.createElement('div')};
  window.BookingSystem = {
    claimEventTicket:()=>{window.__claimCalls++;throw Error('Ticket claiming must not happen');},
    bookingBenefits:async()=>({eventTicketMaxPerDay:2,pointTicketMaxPerRedemption:2,items:[
      {kind:'event',id:'EVENT-GUIDED',title:'限預約活動券',
        selectionId:'EC-GUIDED',selectable:true,statusLabel:'可使用',
        conditionLabel:'符合本次預約服務條件'}
    ]}),
  };
  window.addEventListener('load',()=>window.BookingBenefits.start({},'qa'));
`;
let server, base;
test.beforeAll(async () => {
  server=http.createServer((req,res) => {
    const url=new URL(req.url,'http://127.0.0.1');
    if(files[url.pathname]){
      res.writeHead(200,{'Content-Type':url.pathname.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'});
      res.end(fs.readFileSync(path.join(root,files[url.pathname]),'utf8'));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    if(url.pathname==='/event/') {
      let html=fs.readFileSync(path.join(root,'event/index.html'),'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
        // The fixture injects a synthetic inline auth stub; strip only the
        // fixture page's restrictive CSP, never alter the deployed application.
        .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,'')
        .replace(/<link\b[^>]*>/gi,'');
      html=html.replace('</head>',
        '<style>.hidden{display:none!important}</style>'+(url.searchParams.has('nativePractice')?'<link rel="stylesheet" href="/event-original.css"><link rel="stylesheet" href="/event-ticket-ui.css"><link rel="stylesheet" href="/reservation-original.css">':'')+'<script>'+eventStub+'</script>'+
        '<script defer src="/ticket-booking-choice.js"></script><script defer src="/ticket-live-location.js"></script>'+
        '<script defer src="/event-ticket-ui.js"></script>'+ 
        '<script defer src="/ticket-booking-selections.js"></script>'+
        '<script defer src="/event-app.js"></script>'+(url.searchParams.has('nativeEntry')?'<link rel="stylesheet" href="/user-tour.css"><script defer src="/monthly-tier-benefits.js"></script><script defer src="/user-practice.js"></script><script defer src="/user-tour.js"></script>':'')+'</head>');
      res.end(html);
      return;
    }
    if(url.pathname==='/booking/') {
      res.end('<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">'+
        '<style>.hidden{display:none!important}</style>'+
        '<script>'+bookingStub+'</script><script defer src="/booking-benefits.js"></script></head>'+
        '<body><aside id="bookingTicketGuide" class="hidden"><strong>活動票券預約使用步驟</strong>'+
        '<p id="bookingTicketGuideText"></p></aside>'+
        '<section id="bookingBenefits"><p id="bookingBenefitsStatus"></p><button id="bookingBenefitsRetry"></button>'+
        '<div id="bookingBenefitsList"></div></section></body></html>');
      return;
    }
    res.writeHead(404);res.end('not found');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{if(server)await new Promise(resolve=>server.close(resolve));});
for(const width of [390,1280]){
  test('AC-BOOKING-GUIDE browser '+width+'px: follow booking link and select already issued ticket without claiming',async({page})=>{
    await page.setViewportSize({width,height:850});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/event/?business=shop-a&token=sensitive');
    await expect(page.locator('#eventList .event-ticket')).toHaveCount(1);
    await expect(page.locator('#eventList [data-ticket-action="booking-guide"]')).toHaveCount(0);
    const details=page.locator('#eventList [data-ticket-action="details"]');
    await expect(details).toHaveCount(1);
    await expect(details).toHaveText('查看預約綁定');
    await details.click();
    await expect(page.locator('#ticketModal')).toBeVisible();
    const guide=page.locator('#ticketModal [data-ticket-booking-guide]');
    await expect(guide).toBeVisible();
    await expect(guide).toHaveText('前往預約使用（預約時勾選這張票券）');
    const target=new URL(await guide.getAttribute('href'));
    expect(target.pathname).toBe('/booking/');
    expect(target.searchParams.get('business')).toBe('shop-a');
    expect(target.searchParams.get('eventTicketId')).toBe('EVENT-GUIDED');
    expect(target.searchParams.has('token')).toBe(false);
    await guide.click();
    await expect(page).toHaveURL(/\/booking\/\?business=shop-a&eventTicketId=EVENT-GUIDED/);
    await expect(page.locator('#bookingTicketGuide')).toBeVisible();
    await expect(page.locator('#bookingTicketGuideText')).toContainText('限預約活動券');
    const card=page.locator('#bookingBenefitsList .booking-benefit.is-guided-ticket');
    await expect(card).toHaveCount(1);
    await card.locator('input[data-booking-benefit-kind="event"][data-booking-benefit-id="EC-GUIDED"]').check();
    expect(await page.evaluate(()=>window.BookingBenefits.selectionPayload())).toEqual([{kind:'event',id:'EC-GUIDED'}]);
    expect(await page.evaluate(()=>window.__claimCalls)).toBe(0);
    expect(errors).toEqual([]);
  });
  test('AC-BIND-BOOKING browser '+width+'px: bind eligible existing booking without immediate redemption',async({page})=>{
    await page.setViewportSize({width,height:850});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/event/?business=shop-a&mode=existing');
    const button=page.locator('#eventList [data-ticket-action="bind-booking"]');
    await expect(button).toHaveCount(1);
    await expect(button).toHaveText('綁定已有預約使用');
    await expect(page.locator('#eventList [data-ticket-action="booking-guide"]')).toHaveCount(0);
    await button.click();
    const submit=page.locator('#ticketModalAction');
    await expect(submit).toHaveText('綁定已有預約使用');
    await expect(submit).toBeEnabled();
    page.once('dialog',dialog=>dialog.accept());
    await submit.click();
    await expect.poll(()=>page.evaluate(()=>window.__bindCalls.length)).toBe(1);
    const body=await page.evaluate(()=>window.__bindCalls[0]);
    expect(body.bookingId).toBe('f4b9e063-28dc-4e84-8a83-4e41781344c1');
    expect(body.expectedUpdatedAt).toBe('2026-11-23T00:00:00Z');
    expect(body.benefits).toEqual([{kind:'points',id:'PT-OTHER'},{kind:'event',id:'EC-GUIDED'}]);
    expect(await page.evaluate(()=>window.__eventWrites)).toBe(0);
    expect(errors).toEqual([]);
  });

}

for (const width of [320,1280]) {
  test('AC449: off-date details keep transfer and confirmed bookings, skip GPS and refresh the open dialog at '+width+'px',async({page})=>{
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setViewportSize({width,height:820});
    await page.emulateMedia({colorScheme:width===320?'dark':'light'});
    await page.goto(base+'/event/?nativePractice=1');
    await page.addStyleTag({path:path.join(root,'theme.css')});
    await page.evaluate(()=>{document.documentElement.dataset.theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';});
    const card=title=>page.locator('#eventList .event-ticket').filter({hasText:title});
    const ordinary=card('教學轉贈券');
    const action=page.locator('#ticketModalAction');
    const initialWidth=await ordinary.evaluate(el=>el.scrollWidth);
    await ordinary.getByRole('button',{name:'使用票券'}).click();
    await expect(action).toBeEnabled();
    await page.evaluate(async()=>{
      window.availableOffer=structuredClone(qaNativeOffers[0]);
      const blocked={directUseDateBlocked:true,usageDisabledReason:'今天非指定使用日，暫時無法直接使用這張票券。',canUse:false,eligibleBookings:[]};
      Object.assign(qaNativeOffers[0],blocked);
      Object.assign(qaNativeOffers[1],blocked,{receivedAsGift:true});
      await qaNativeRefresh();
    });
    await expect(action).toBeDisabled();
    await expect(action).toBeHidden();
    await expect(page.locator('#ticketModalStatus')).toContainText('今天非指定使用日');
    await page.locator('#closeTicketModal').click();
    await expect(ordinary).toContainText('今天非指定使用日');
    await expect(ordinary).not.toContainText('已發放，可使用');
    // The original clipped decorative ::before extends 74px beyond the card.
    // Check that this width stays fixed and the actual text and buttons fit.
    expect(await ordinary.evaluate(el=>el.scrollWidth)).toBe(initialWidth);
    expect(await ordinary.evaluate(el=>{
      const card=el.getBoundingClientRect();
      const controls=[...el.querySelectorAll('.event-ticket-action small,.event-ticket-action button')];
      return card.left>=0 && card.right<=innerWidth && controls.length>=3 && controls.every(item=>{
        const rect=item.getBoundingClientRect();
        return rect.left>=card.left && rect.right<=card.right && item.scrollWidth<=item.clientWidth+1;
      });
    })).toBe(true);
    await expect(ordinary.getByRole('button',{name:'轉贈好友'})).toBeVisible();
    await expect(ordinary.getByRole('button',{name:'使用票券'})).toHaveCount(0);
    await expect(card('教學綁定券').locator('[data-ticket-action="bind-booking"]')).toBeVisible();
    const gift=card('教學定位券');
    await expect(gift.getByRole('button',{name:'轉贈好友'})).toHaveCount(0);
    await gift.getByRole('button',{name:'查看票券詳情'}).click();
    await expect(page.locator('#ticketModalStatus')).toContainText('好友贈送');
    await expect(page.locator('#ticketModalStatus')).toContainText('今天非指定使用日');
    await expect(page.locator('#ticketModalLocationButton')).toBeHidden();
    await expect(page.locator('#ticketModalLocationStatus')).toBeHidden();
    await expect(action).toBeDisabled();
    await page.locator('#closeTicketModal').click();
    await ordinary.getByRole('button',{name:'查看票券詳情'}).press('Enter');
    await expect(page.locator('#closeTicketModal')).toBeFocused();
    await page.evaluate(async()=>{qaNativeOffers[0]=window.availableOffer;await qaNativeRefresh();});
    await expect(action).toBeEnabled();
    await expect(page.locator('#ticketModalStatus')).toContainText('確認後可直接使用並核銷');
    expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
    expect(errors).toEqual([]);
  });
}

for (const change of ['date','removed','revoked','regranted','member','restored','store']) {
test('AC449: no stale direct redemption or leaked watch during the final GPS check / '+change,async({page})=>{
  await page.goto(base+'/event/?nativePractice=1');
  await expect(page.locator('#eventView')).toBeVisible();
  await page.evaluate(()=>{
    window.closedWatches=[];
    navigator.geolocation.watchPosition=callback=>{
      window.gpsFix=age=>callback({coords:{latitude:22,longitude:120,accuracy:2},timestamp:Date.now()-age});
      window.gpsFix(0);
      return 449;
    };
    navigator.geolocation.clearWatch=id=>window.closedWatches.push(id);
    window.confirm=()=>{
      // Keep the second GPS read pending until the updated offer arrives.
      window.gpsFix(30000);
      window.confirmedUse=true;
      return true;
    };
  });
  await page.locator('[data-event-ticket-id="EVENT-GPS"][data-ticket-action="use"]').click();
  await page.locator('#ticketModalAction').click();
  await page.waitForFunction(()=>window.confirmedUse);
  await page.evaluate(async change=>{
    if(change==='date') {
      Object.assign(qaNativeOffers[1],{directUseDateBlocked:true,usageDisabledReason:'今天非指定使用日。',canUse:false,eligibleBookings:[]});
      await qaNativeRefresh();
    } else if(change==='removed') {
      // The campaign remains available, but only to a different physical claim.
      qaNativeOffers[1].claim.claimId='CLAIM-SIBLING';
      await qaNativeRefresh();
    } else if(change==='restored') {
      const saved=structuredClone(qaNativeOffers[1]);
      qaNativeOffers[1].claim.claimId='CLAIM-SIBLING';
      await qaNativeRefresh();
      // Eligibility returning later must not resurrect the previous confirmation.
      qaNativeOffers[1]=saved;
      await qaNativeRefresh();
    } else if(change==='store') {
      window.BusinessContext.generation=2;
      window.dispatchEvent(new Event('business:features-changed'));
    } else if(change==='member') {
      window.dispatchEvent(new Event('member:access-ended'));
    } else {
      window.BusinessContext.allows=()=>false;
      window.dispatchEvent(new Event('business:features-changed'));
      if(change==='regranted'){
        window.BusinessContext.allows=()=>true;
        window.dispatchEvent(new Event('business:features-changed'));
      }
    }
    // No further browser location response may be available.
  },change);
  expect(await page.evaluate(()=>window.closedWatches)).toEqual([449]);
  await expect(page.locator('#ticketModal')).toHaveAttribute('aria-busy','false');
  await page.evaluate(()=>window.gpsFix(0));
  expect(await page.evaluate(()=>window.__nativeCalls)).toEqual([]);
  if(change==='date')await expect(page.locator('#ticketModalStatus')).toContainText('今天非指定使用日');
  else await expect(page.locator('#ticketModal')).toBeHidden();
  await expect(page.locator('#ticketModalAction')).toBeHidden();
  expect(await page.evaluate(()=>window.closedWatches)).toEqual([449]);
});
}

test('AC449: an uncertain direct redemption stays locked on reopening the same claim',async({page})=>{
  await page.goto(base+'/event/?nativePractice=1');
  await expect(page.locator('#eventView')).toBeVisible();
  await page.evaluate(()=>{
    const request=MemberSystem.request;
    MemberSystem.request=async(...args)=>{
      if(args[3]!=='user.event.ticket.redeem')return request(...args);
      __nativeCalls.push(args[4].claimId);
      throw Object.assign(new Error('unknown delivery'),{code:'API_RESPONSE_UNCERTAIN'});
    };
    window.confirm=()=>true;
  });
  const open=page.locator('[data-event-ticket-id="EVENT-TRANSFER"][data-ticket-action="use"]');
  await open.click();
  await page.locator('#ticketModalAction').click();
  await expect(page.locator('#refreshTicketButton')).toBeVisible();
  await page.locator('#closeTicketModal').click();
  await open.click();
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
  await expect(page.locator('#refreshTicketButton')).toBeVisible();
  expect(await page.evaluate(()=>window.__nativeCalls)).toEqual(['CLAIM-TRANSFER']);
});

test('R3 event original controls transfer, simulated GPS redemption and binding without issuing real mutations or leaving the page',async({page})=>{
 await page.goto(base+'/event/?nativePractice=1');await expect(page.locator('#eventView')).toBeVisible();
 expect(await page.evaluate(()=>window.NativeEventTicketPractice.start(()=>true))).toBe(true);
 const card=title=>page.locator('#eventList .event-ticket').filter({hasText:title});
 await card('教學轉贈券').locator('[data-ticket-action="transfer"]').click();
 await page.locator('#ticketTransferFriendSelect').selectOption('PRACTICE-EVENT-FRIEND');
 page.once('dialog',dialog=>dialog.accept());await page.locator('#ticketTransferButton').click();
 await expect(page.locator('#ticketModalResult')).toContainText('模擬轉贈完成');
 await page.locator('#closeTicketModal').click();
 await card('教學定位券').locator('[data-ticket-action="use"]').click();
 await expect(page.locator('#ticketModalAction')).toBeDisabled();await expect(page.locator('#ticketModalLocationStatus')).toContainText('教學');
 await page.locator('#ticketModalLocationButton').click();await expect(page.locator('#ticketModalAction')).toBeEnabled();
 page.once('dialog',dialog=>dialog.accept());await page.locator('#ticketModalAction').click();await expect(page.locator('#ticketModalResult')).toContainText('模擬使用完成');
 await page.locator('#closeTicketModal').click();
 await card('教學綁定券').locator('[data-ticket-action="bind-booking"]').click();page.once('dialog',dialog=>dialog.accept());await page.locator('#ticketModalAction').click();
 await expect(page.locator('#ticketModalResult')).toContainText('模擬綁定完成');await page.locator('#closeTicketModal').click();
 await card('教學前往預約券').locator('[data-ticket-action="details"]').click();await page.locator('[data-ticket-booking-guide]').click();
 await expect(page).toHaveURL(/\/event\/\?nativePractice=1/);await expect(page.locator('#ticketModalMessage')).toContainText('不會跳轉');
 expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
 await page.keyboard.press('Escape');await expect(page.locator('#ticketModal')).toBeHidden();
 await card('教學轉贈券').locator('[data-ticket-action="transfer"]').click();
 await page.locator('#ticketTransferFriendSelect').selectOption('QA-NORMAL-FRIEND');
 page.once('dialog',dialog=>dialog.accept());await page.locator('#ticketTransferButton').click();
 await expect(page.locator('#ticketModalMessage')).toContainText('隔離正常動作確認');
 expect(await page.evaluate(()=>window.__nativeCalls.map(c=>c.action))).toEqual(['member.friend.list','user.event.ticket.transfer']);
});
test('R3 event original reservation rows simulate cancellation and restore, stale practice controls cannot become real actions',async({page})=>{
 await page.goto(base+'/event/?nativePractice=1');await expect(page.locator('#eventView')).toBeVisible();
 const card=page.locator('#eventList .event-ticket').filter({hasText:'教學保留券'}),details=card.locator('.ticket-reservation-disclosure');
 await details.locator('summary').click();await expect(details).toHaveJSProperty('open',true);
 expect(await page.evaluate(()=>window.NativeEventTicketPractice.start(()=>true))).toBe(true);
 const general=details.getByRole('button',{name:/一般預約票券/}),snapshot=details.getByRole('button',{name:/快照.*票券/});
 page.once('dialog',dialog=>dialog.accept());await general.click();await expect(general).toHaveCount(0);
 page.once('dialog',dialog=>dialog.accept());await snapshot.click();await expect(details).toHaveCount(0);
 expect(await page.evaluate(()=>[qaNativeOffers[4].bookingSelections.length,qaNativeOffers[4].pendingSnapshots.length,window.__nativeCalls.length])).toEqual([1,1,0]);
 await page.keyboard.press('Escape');await expect(details).toHaveJSProperty('open',true);await expect(general).toBeVisible();await expect(snapshot).toBeVisible();
 expect(await page.evaluate(()=>window.NativeEventTicketPractice.start(()=>true))).toBe(true);
 await page.evaluate(async()=>{window.__staleCancel=document.querySelector('.ticket-reservation-cancel');qaNativeOffers[4].bookingSelections[0].editable=false;await qaNativeRefresh();window.__staleCancel.click();});
 await expect(general).toHaveCount(0);expect(await page.evaluate(()=>window.__nativeCalls)).toEqual([]);
});

test('R3 genuine event 使用教學 entry keeps original transfer and GPS redemption safe across sub-dialog closing',async({page})=>{
 const current=page.locator('[data-native-practice-target]');
 const step=page.locator('#nativePracticeStep');
 const check=async selector=>{
  await expect(current).toHaveCount(1);
  await expect(page.locator(selector)).toHaveAttribute('data-native-practice-target','true');
  await expect(current).toHaveAttribute('aria-describedby',/nativePracticeStep/);
  await expect(step).toBeVisible();
 };
 await page.goto(base+'/event/?nativePractice=1&nativeEntry');
 await expect(page.locator('#eventView')).toBeVisible();
 const launch=page.locator('#openMemberTour');
 await launch.click();
 await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await expect(page.locator('#memberPractice')).toBeHidden();
 await check('[data-member-monthly-tier-widget] > summary');
 await spotlight(page,current,page.locator('#eventList [data-ticket-action="transfer"]').first());
 await current.click();
 await check('button[data-tier-key="silver"]');
 await current.click();
 await expect(current).toHaveAttribute('data-ticket-action',/^(use|bind-booking)$/);
 const card=title=>page.locator('#eventList .event-ticket').filter({hasText:title});
 await card('教學轉贈券').locator('[data-ticket-action="transfer"]').click();
 await check('#ticketTransferFriendSelect');
 await spotlight(page,current,page.locator('#ticketTransferButton'));
 await page.locator('#ticketTransferFriendSelect').selectOption('PRACTICE-EVENT-FRIEND');
 await check('#ticketTransferButton');
 page.once('dialog',d=>d.accept());
 await page.locator('#ticketTransferButton').click();
 await expect(page.locator('#ticketModalResult')).toContainText('模擬轉贈完成');
 await check('#closeTicketModal');
 await page.locator('#closeTicketModal').click();
 await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await card('教學定位券').locator('[data-ticket-action="use"]').click();
 await expect(page.locator('#ticketModalAction')).toBeDisabled();
 await check('#ticketModalLocationButton');
 await page.locator('#ticketModalLocationButton').click();
 await check('#ticketModalAction');
 page.once('dialog',d=>d.accept());
 await page.locator('#ticketModalAction').click();
 await expect(page.locator('#ticketModalResult')).toContainText('模擬使用完成');
 await check('#closeTicketModal');
 await page.locator('#closeTicketModal').click();
 await check('.ticket-reservation-summary');
 await page.locator('.ticket-reservation-summary').click();
 await expect(current).toHaveClass(/ticket-reservation-cancel/);
 await spotlight(page,current,card('教學定位券').locator('[data-ticket-action="use"]'));
 await card('教學定位券').locator('[data-ticket-action="use"]').click();
 await expect(page.locator('#ticketModal')).toBeHidden();
 await step.getByRole('button',{name:'返回選券'}).click();
 expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
 await card('教學定位券').locator('[data-ticket-action="use"]').click();
 await expect(page.locator('#ticketModal')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.locator('#nativePagePracticeNotice')).toHaveCount(0);
 await expect(current).toHaveCount(0);
 await expect(step).toHaveCount(0);
 await expect(page.locator('#ticketModal')).toBeHidden();
 await expect(launch).toBeFocused();
 await card('教學轉贈券').locator('[data-ticket-action="transfer"]').click();
 await page.locator('#ticketTransferFriendSelect').selectOption('QA-NORMAL-FRIEND');
 page.once('dialog',d=>d.accept());
 await page.locator('#ticketTransferButton').click();
 await expect(page.locator('#ticketModalMessage')).toContainText('隔離正常動作確認');
 expect(await page.evaluate(()=>window.__nativeCalls.map(c=>c.action))).toEqual(['member.friend.list','user.event.ticket.transfer']);
});

test('R3 genuine event tutorial access revocation clears open practice and stale control cannot send',async({page})=>{
 await page.goto(base+'/event/?nativePractice=1&nativeEntry');await expect(page.locator('#eventView')).toBeVisible();
 await page.locator('#openMemberTour').click();
 await page.locator('[data-skip-practice-tier]').click();
 const card=page.locator('#eventList .event-ticket').filter({hasText:'教學轉贈券'});
 await card.locator('[data-ticket-action="transfer"]').evaluate(button=>window.qaStalePracticeEventButton=button);
 await card.locator('[data-ticket-action="transfer"]').click();
 await page.locator('#ticketTransferFriendSelect').selectOption('PRACTICE-EVENT-FRIEND');
 await page.evaluate(()=>{window.dispatchEvent(new CustomEvent('member:access-ended',{detail:{code:'MEMBER_IDLE_EXPIRED'}}));window.qaStalePracticeEventButton.click();document.getElementById('ticketTransferButton').click();});
 await expect(page.locator('#ticketModal')).toBeHidden();await expect(page.locator('#nativePagePracticeNotice')).toHaveCount(0);
 await expect(page.locator('[data-practice-spotlight]')).toHaveCount(0);
 expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

test('R3 genuine event practice restores original monthly tier disclosure and selection from lazy view',async({page})=>{
 await page.goto(base+'/event/?nativePractice=1&nativeEntry');await expect(page.locator('#eventView')).toBeVisible();
 const widget=page.locator('[data-member-monthly-tier-widget]'),launch=page.locator('#openMemberTour');
 await expect(widget).not.toHaveJSProperty('open',true);await launch.click();
 await widget.locator('summary').click();
 const general=widget.locator('button[data-tier-key="general"]'),silver=widget.locator('button[data-tier-key="silver"]');
 await expect(general).toHaveAttribute('aria-pressed','true');await silver.click();await expect(silver).toHaveAttribute('aria-pressed','true');
 await page.locator('#nativePagePracticeNotice').getByRole('button',{name:'結束教學'}).click();
 await expect(widget).toHaveJSProperty('open',false);await expect(general).toHaveAttribute('aria-pressed','true');
 await expect(launch).toBeFocused();expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

test('R3 genuine event booking choice remains separate from the original draft after leaving practice',async({page})=>{
 await page.goto(base+'/event/?nativePractice=1&nativeEntry');
 await expect(page.locator('#eventView')).toBeVisible();
 const original='f4b9e063-28dc-4e84-8a83-4e41781344c1',practice='f4b9e063-28dc-4e84-8a83-4e41781344c2';
 await page.evaluate(async bookingId=>{
  qaNativeOffers[2].eligibleBookings.push({bookingId,bookingDate:'2099-01-02',startTime:'11:00'});
  await qaNativeRefresh();
 },practice);
 const bind=page.locator('#eventList .event-ticket').filter({hasText:'教學綁定券'}).locator('[data-ticket-action="bind-booking"]');
 const choice=page.locator('[data-ticket-booking-choice] select');
 await bind.click();await choice.selectOption(original);await page.locator('#closeTicketModal').click();
 await page.locator('#openMemberTour').click();await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await page.locator('[data-skip-practice-tier]').click();
 await bind.click();await expect(choice).toHaveValue('');await expect(page.locator('#ticketModalAction')).toBeDisabled();
 await choice.selectOption(practice);await expect(page.locator('#ticketModalAction')).toBeEnabled();
 await page.keyboard.press('Escape');await expect(page.locator('#nativePagePracticeNotice')).toHaveCount(0);
 await bind.click();await expect(choice).toHaveValue(original);
 expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

for(const change of ['none','revoke','business','member','restart','features','identity-cleared','denied']){
 test('AC-961 delayed tier refresh after genuine event tutorial exit / '+change,async({page})=>{
  await page.goto(base+'/event/?nativePractice=1&nativeEntry');
  const panel=page.locator('[data-member-monthly-tier-widget]');
  const launch=page.locator('#openMemberTour'),notice=page.locator('#nativePagePracticeNotice');
  const silver=panel.locator('button[data-tier-key="silver"]');
  const details=panel.locator('details.member-monthly-privilege-explanation');
  const overview=panel.locator('[data-member-monthly-tier-overview]');
  await expect(launch).toBeVisible();
  await page.evaluate(()=>{
   const request=MemberSystem.request;
   window.qaTierReads=0;
   MemberSystem.request=async(...args)=>{
    const response=await request(...args);
    if(args[3]==='user.member.monthly-tier-benefits'){
     if(++window.qaTierReads===2)await new Promise(resolve=>{window.qaReleaseTier=resolve;});
     for(const tier of response.tiers)tier.privileges={activityBonusPercent:10,friendBookingBonusPercent:5,companionBookingBonusPercent:2};
    }
    return response;
   };
  });
  await panel.locator(':scope > summary').click();
  await silver.click();
  await expect(details).toHaveCount(3);
  for(const index of [0,2])await details.nth(index).locator('summary').click();
  await launch.click();
  await panel.locator('button[data-tier-key="general"]').click();
  await panel.locator('[data-member-monthly-tier-reload]').click();
  await expect(overview).toHaveAttribute('aria-busy','true');
  await notice.getByRole('button',{name:'結束教學'}).click();
  await expect(notice).toHaveCount(0);
  await expect(launch).toBeFocused();
  if(change==='restart')await launch.click();
  await page.evaluate(async change=>{
   if(change==='revoke')window.dispatchEvent(new Event('member:access-ended'));
   if(change==='identity-cleared')window.dispatchEvent(new CustomEvent('member-profile-ready',{detail:{profile:null}}));
   if(change==='denied')window.BusinessContext.allows=()=>false;
   if(change==='features')window.dispatchEvent(new Event('business:features-changed'));
   if(change==='business')window.BusinessContext.generation=1;
   if(change==='member'){
    await MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{},'qa-other',
     {lineUserId:'qa-other',tierKey:'general',status:'active',profileComplete:true},'event');
   }
   window.qaReleaseTier();
  },change);
  await expect(overview).toHaveAttribute('aria-busy','false');
  await expect(silver).toHaveAttribute('aria-pressed',String(change==='none'),{timeout:1500});
  expect(await details.evaluateAll(rows=>rows.map(row=>row.open))).toEqual(change==='none'?[true,false,true]:[false,false,false]);
  expect(await page.evaluate(()=>[window.qaTierReads,window.__nativeCalls,window.__gpsCalls])).toEqual([change==='member'?3:2,[],0]);
 });
}
