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
    window.NativeEventTicketTutorialEnabled=true;window.__nativeCalls=[];window.__gpsCalls=0;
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
      if(nativeMode){if(action==='user.event.bootstrap')return {profile:{displayName:'QA會員',memberCode:'QA-SELF'},usedTickets:[],bookingSelections:[],usedTicketCount:0,offers:structuredClone(qaNativeOffers)};window.__nativeCalls.push({action,payload});if(action==='member.friend.list')return {friends:[{memberCode:'QA-NORMAL-FRIEND',displayName:'QA正常好友',status:'accepted'}]};throw Error('隔離正常動作確認');}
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
    if(url.pathname!=='/event/' && url.pathname!=='/booking/') {
      res.writeHead(404);res.end('not found');return;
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
        '<script defer src="/event-app.js"></script></head>');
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

async function eventWithTwoBookings(page) {
  await page.goto(base+'/event/?nativePractice=1');
  await expect(page.locator('#eventView')).toBeVisible();
  const ids=await page.evaluate(async()=>{
    const bookings=qaNativeOffers.find(offer=>offer.ticket.eventTicketId==='EVENT-BIND').eligibleBookings;
    bookings.push({...bookings[0],bookingId:'df7234ea-3626-4b80-91d9-f2ab15de9c22',startTime:'14:00'});
    await qaNativeRefresh();
    return bookings.map(row=>row.bookingId);
  });
  return {
    ids,
    open:page.locator('#eventList [data-ticket-action="bind-booking"]'),
    choice:page.locator('[data-ticket-booking-choice] select'),
    action:page.locator('#ticketModalAction'),
  };
}

for (const [width,withDraft] of [[390,true],[1280,false]]) {
  test('R3 event booking choice isolates practice and restores normal selection at '+width+'px',async({page})=>{
    await page.setViewportSize({width,height:844});
    const {ids,open,choice,action}=await eventWithTwoBookings(page);
    if(withDraft) {
      await open.click();
      await choice.selectOption(ids[0]);
      await page.locator('#closeTicketModal').click();
    }
    expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
    await open.click();
    expect.soft(await choice.inputValue()).toBe('');
    expect.soft(await action.isDisabled()).toBe(true);
    await choice.selectOption(ids[1]);
    await page.evaluate(()=>qaNativeRefresh());
    await expect(choice).toHaveValue(ids[1]);
    page.once('dialog',dialog=>dialog.accept());
    await action.click();
    await expect(page.locator('#ticketModalResult')).toContainText('模擬綁定完成');
    await page.keyboard.press('Escape');
    await expect(page.locator('#syncNotice')).toBeHidden();
    await open.click();
    expect(await choice.inputValue()).toBe(withDraft?ids[0]:'');
    expect(await action.isEnabled()).toBe(withDraft);
    expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
  });
}

test('R3 event member change discards both drafts and simulation notice before normal controls return',async({page})=>{
  const {ids,open,choice,action}=await eventWithTwoBookings(page);
  await open.click();
  await choice.selectOption(ids[0]);
  await page.locator('#closeTicketModal').click();
  expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
  await open.click();
  await choice.selectOption(ids[1]);
  await page.evaluate(async()=>{
    const request=MemberSystem.request;
    MemberSystem.request=async(...args)=>{
      const result=await request(...args);
      if(args[3]==='user.event.bootstrap')result.profile.memberCode='QA-NEXT';
      return result;
    };
    await qaNativeRefresh();
  });
  await expect(page.locator('#ticketModal')).toBeHidden();
  expect.soft(await page.locator('#syncNotice').isVisible()).toBe(false);
  await open.click();
  expect(await choice.inputValue()).toBe('');
  await expect(action).toBeDisabled();
  expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

for (const event of ['refresh failed','pagehide']) {
  test('R3 event ends practice cleanly on '+event+' and keeps the original ticket controls usable',async({page})=>{
    const {open,choice,action}=await eventWithTwoBookings(page);
    expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
    const transfer=page.locator('#eventList .event-ticket').filter({hasText:'教學轉贈券'}).locator('[data-ticket-action="transfer"]');
    await transfer.click();
    await page.locator('#ticketTransferFriendSelect').selectOption('PRACTICE-EVENT-FRIEND');
    if(event==='pagehide'){
      await page.evaluate(()=>{
        window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      });
    }else{
      const error=await page.evaluate(async()=>{
        const request=MemberSystem.request;
        MemberSystem.request=async()=>{throw Error('network offline');};
        try {await qaNativeRefresh();}catch(err){return err.message;}finally{MemberSystem.request=request;}
      });
      expect(error).toBe('network offline');
      await expect(page.locator('#syncNotice')).toContainText('練習已結束');
    }
    await expect(page.locator('#ticketModal')).toBeHidden();
    expect.soft(await page.locator('#ticketTransferFriendSelect').inputValue()).toBe('');
    expect.soft(await page.locator('#syncNotice').textContent()).not.toMatch(/教學|模擬/);
    await open.click();
    expect(await page.locator('#ticketModal').isVisible()).toBe(true);
    await expect(choice).toHaveValue('');
    await expect(action).toBeDisabled();
    expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
  });
}

test('R3 event late failure of an older read cannot end a current exercise after a successful refresh',async({page})=>{
  const {ids,open,choice,action}=await eventWithTwoBookings(page);
  expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
  await open.click();
  await choice.selectOption(ids[1]);
  const failedRead=await page.evaluate(async()=>{
    const request=MemberSystem.request;
    let fail;
    MemberSystem.request=()=>new Promise((_,reject)=>{fail=reject;});
    const pending=qaNativeRefresh().catch(error=>error.message);
    MemberSystem.request=request;
    await qaNativeRefresh();
    fail(Error('earlier request failed'));
    return pending;
  });
  expect(failedRead).toBe('earlier request failed');
  expect(await page.locator('#ticketModal').isVisible()).toBe(true);
  await expect(choice).toHaveValue(ids[1]);
  page.once('dialog',dialog=>dialog.accept());
  await action.click();
  await expect(page.locator('#ticketModalResult')).toContainText('模擬綁定完成');
  expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

test('R3 event revocation during transfer removes the prior booking draft even without opening a binding in practice',async({page})=>{
  const {ids,open,choice}=await eventWithTwoBookings(page);
  await open.click();
  await choice.selectOption(ids[0]);
  await page.locator('#closeTicketModal').click();
  expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
  await page.locator('#eventList .event-ticket').filter({hasText:'教學轉贈券'}).locator('[data-ticket-action="transfer"]').click();
  await page.locator('#ticketTransferFriendSelect').selectOption('PRACTICE-EVENT-FRIEND');
  await page.evaluate(()=>{
    BusinessContext.allows=()=>false;
    window.dispatchEvent(new Event('business:features-changed'));
  });
  await expect(page.locator('#ticketModal')).toBeHidden();
  expect.soft(await page.locator('#syncNotice').isVisible()).toBe(false);
  expect.soft(await page.locator('#ticketTransferFriendSelect').inputValue()).toBe('');
  expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(false);
  await page.evaluate(async()=>{
    BusinessContext.allows=()=>true;
    await qaNativeRefresh();
  });
  await open.click();
  expect(await choice.inputValue()).toBe('');
  expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

test('R3 event eligibility changes cancel practice and recheck the old draft against the current booking list',async({page})=>{
  const {ids,open,choice,action}=await eventWithTwoBookings(page);
  await open.click();
  await choice.selectOption(ids[0]);
  await page.locator('#closeTicketModal').click();
  expect(await page.evaluate(()=>NativeEventTicketPractice.start(()=>true))).toBe(true);
  await open.click();
  await choice.selectOption(ids[1]);
  await page.evaluate(async()=>{
    const bookings=qaNativeOffers.find(offer=>offer.ticket.eventTicketId==='EVENT-BIND').eligibleBookings;
    bookings[0].bookingId='270b3b20-63c1-40a4-a087-a80042114722';
    await qaNativeRefresh();
  });
  await expect(page.locator('#ticketModal')).toBeHidden();
  await expect(page.locator('#syncNotice')).toBeHidden();
  await open.click();
  await expect(choice).toHaveValue('');
  await expect(action).toBeDisabled();
  expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});

test('R3 event invalidated caller scope discards the normal draft on explicit exit',async({page})=>{
  const {ids,open,choice,action}=await eventWithTwoBookings(page);
  await open.click();
  await choice.selectOption(ids[0]);
  await page.locator('#closeTicketModal').click();
  expect(await page.evaluate(()=>{
    window.qaPracticeScope=true;
    return NativeEventTicketPractice.start(()=>window.qaPracticeScope);
  })).toBe(true);
  await open.click();
  await choice.selectOption(ids[1]);
  await page.evaluate(async()=>{
    window.qaPracticeScope=false;
    NativeEventTicketPractice.stop();
    await qaNativeRefresh();
  });
  await expect(page.locator('#ticketModal')).toBeHidden();
  await expect(page.locator('#syncNotice')).toBeHidden();
  await open.click();
  expect(await choice.inputValue()).toBe('');
  await expect(action).toBeDisabled();
  expect(await page.evaluate(()=>[window.__nativeCalls,window.__gpsCalls])).toEqual([[],0]);
});
