// AC-EVENT-GROUP-001..005: member event tickets stay readable by eligibility, never authorizing redemption in the UI.
const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const ids = [
  'app','loadingView','loadingProgress','loadingProgressBar','loadingProgressText','loadingStatus',
  'errorView','errorTitle','errorMessage','joinMemberButton','retryButton','eventView','displayName',
  'membershipProgress','eventSummary','eventList','emptyView','usedTicketHistory','usedTicketHistorySummary',
  'usedTicketList','ticketModal','closeTicketModal','ticketModalType','ticketModalTitle','ticketModalDate',
  'ticketModalDescription','ticketModalUsageMethod','ticketModalUsageInstructions','ticketModalServiceRequirement',
  'ticketModalAmountRequirement','ticketModalPrizes','ticketModalStatus','ticketModalProcessing',
  'ticketModalProcessingText','ticketModalResult','ticketModalAction','refreshTicketButton',
  'ticketModalMessage','ticketModalLocationStatus','ticketModalLocationButton',
  'ticketTransferPanel','ticketTransferFriendSelect','ticketTransferStatus','ticketTransferButton'
];
const markupForId = (id) => {
  if (id === 'ticketTransferFriendSelect') return '<select id="ticketTransferFriendSelect"><option value="">選擇</option></select>';
  if (id === 'ticketTransferPanel') return '<section id="ticketTransferPanel" hidden></section>';
  if (id.includes('Button') || ['closeTicketModal','joinMemberButton','retryButton','ticketModalAction'].includes(id))
    return '<button id="' + id + '" type="button"></button>';
  return '<div id="' + id + '"></div>';
};
// Keep the modal's real nested card structure for inherited tier-style assertions.
const modalStart = ids.indexOf('ticketModal');
const markup = ids.slice(0, modalStart).map(markupForId).join('\n')
  + '<div id="ticketModal" class="ticket-modal hidden"><div class="ticket-modal-card">'
  + ids.slice(modalStart + 1).map(markupForId).join('\n')
  + '</div></div>';
const bootstrap = `
  const cardStyles={ACTIVE:'sunset',GOLD:'gold',FLAG:'rose',GIFT:'mint',BOOK:'forest',OLD:'ocean',AWAY:'cherry'};
  const offer=(id,title,tierEligible,canUse,extra={})=>({
    ticket:{eventTicketId:id,title,description:'票券使用說明',ticketType:'coupon',
      startsOn:'2026-11-01',endsOn:'2026-12-31',allowedTierLabels:tierEligible?['一般會員']:['金級會員'],
      accent:'#e3e3e3',accentMode:'lowest_tier',tierStyleKey:cardStyles[id]||'forest'},
    claim:{claimId:'CLAIM-'+id,status:'available'},availability:'active',
    tierEligible,canUse,...extra
  });
  window.__offers=[
    offer('ACTIVE','一般可用券',true,true),
    offer('GOLD','金級限定券',false,false,{locked:true,lockReason:'需要金級會員'}),
    offer('FLAG','政策尚未解鎖券',true,false,{locked:true,lockReason:'需解鎖票券條件'}),
    offer('GIFT','好友贈送高階券',true,true,{receivedAsGift:true,giftFromDisplayName:'好友'}),
    offer('BOOK','需預約券',true,false),
    offer('OLD','已到期券',true,false,{availability:'expired'}),
    offer('AWAY','已轉贈出去的券',true,false,{transferredOut:true})
  ];
  window.MemberSystem={
    bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=>'synthetic-token',
    subscribeRealtime(_cfg,_surface,cb){window.__realtime=cb;},
    request:async()=>({profile:{displayName:'測試會員'},offers:window.__offers,
      usedTickets:window.__history||[],usedTicketCount:(window.__history||[]).length,bookingSelections:[]})
  };
  window.MembershipProgress={render(){}};
`;
const html = [
  '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<style>.hidden{display:none!important}</style>',
  '<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/theme.css">',
  '<link rel="stylesheet" href="/event-ticket-ui.css">',
  '<script>' + bootstrap + '</script>',
  '<script defer src="/event-ticket-ui.js"></script><script defer src="/app.js"></script></head><body>',
  '<main id="app"><div id="syncNotice"></div>' + markup + '</main>',
  '<script>document.getElementById("ticketModal").classList.add("hidden");</script>',
  '</body></html>'
].join('\n');
const resources = {'/app.js':'event/app.js','/event-ticket-ui.js':'event-ticket-ui.js',
  '/styles.css':'event/styles.css','/event-ticket-ui.css':'event-ticket-ui.css','/theme.css':'theme.css'};
let server, base;
test.beforeAll(async () => {
  server=http.createServer((req,res)=>{
    if(resources[req.url]){
      res.writeHead(200,{'Content-Type':req.url.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'});
      res.end(fs.readFileSync(path.join(root,resources[req.url]),'utf8'));return;
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{if(server)await new Promise(resolve=>server.close(resolve));});

for (const width of [390,1280]) {
  test('AC-EVENT-GROUP-001..003: group by server tier eligibility, preserve issued/gift/expired cards at '+width+'px',async({page})=>{
    const errors=[];page.on('pageerror',(e)=>errors.push(e.message));
    await page.setViewportSize({width,height:850});
    await page.goto(base+'/');
    const available=page.locator('#eventList .event-offer-group--available');
    const locked=page.locator('#eventList .event-offer-group--locked');
    await expect(available.getByRole('heading',{name:/可以使用/})).toBeVisible();
    await expect(locked.getByRole('heading',{name:'尚未開放使用',exact:true})).toBeVisible();
    await expect(available.locator('.event-ticket')).toHaveCount(4);
    await expect(locked.locator('.event-ticket')).toHaveCount(2);
    await expect(available).toContainText('好友贈送高階券');
    await expect(available).toContainText('已到期券');
    await expect(available).not.toContainText('金級限定券');
    await expect(locked).toContainText('金級限定券');
    await expect(locked).toContainText('政策尚未解鎖券');
    await expect(page.locator('#eventList')).not.toContainText('已轉贈出去的券');
    await expect(locked.getByRole('button',{name:'查看適用條件'})).toHaveCount(2);
    await locked.getByRole('button',{name:'查看適用條件'}).first().click();
    await expect(page.locator('#ticketModalStatus')).toContainText('需要金級會員');
    await expect(page.locator('#ticketModalAction')).toBeDisabled();
    await page.locator('#closeTicketModal').click();
    await locked.getByRole('button',{name:'查看適用條件'}).last().click();
    await expect(page.locator('#ticketModalStatus')).toContainText('需解鎖票券條件');
    await expect(page.locator('#ticketModalAction')).toBeDisabled();
    expect(errors).toEqual([]);
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1);
    expect(overflow).toBe(false);
  });
}
test('AC-EVENT-GROUP-004..005: realtime tier changes reclassify cards without stale groups or extra requests',async({page})=>{
  await page.goto(base+'/');
  await expect(page.locator('.event-offer-group--locked .event-ticket')).toHaveCount(2);
  await page.waitForFunction(()=>typeof window.__realtime === 'function');
  await page.evaluate(async()=>{
    window.__offers=window.__offers.map(o=>o.ticket.eventTicketId==='GOLD'?{...o,tierEligible:true,locked:false,canUse:true}:o);
    await window.__realtime();
  });
  await expect(page.locator('.event-offer-group--available .event-ticket')).toHaveCount(5);
  await expect(page.locator('.event-offer-group--locked .event-ticket')).toHaveCount(1);
  await expect(page.locator('.event-offer-group--locked')).toContainText('政策尚未解鎖券');
});

test('administrator source remains on the exact physical ticket at 320px',async({page})=>{
  await page.setViewportSize({width:320,height:740});
  await page.goto(base+'/');
  await page.waitForFunction(()=>typeof window.__realtime==='function');
  await page.evaluate(async()=>{
    const ordinary=window.__offers.find(offer=>offer.ticket.eventTicketId==='GOLD');
    window.__offers.push({...ordinary,tierEligible:true,locked:false,canUse:false,
      claim:{claimId:'DIRECT-GOLD',status:'available',sourceLabel:'管理員發放'}});
    await window.__realtime();
  });
  const direct=page.locator('.event-offer-group--available .event-ticket').filter({hasText:'金級限定券'});
  const ordinary=page.locator('.event-offer-group--locked .event-ticket').filter({hasText:'金級限定券'});
  await expect(direct).toContainText('管理員發放');
  await expect(ordinary).not.toContainText('管理員發放');
  await direct.getByRole('button',{name:'查看預約綁定',exact:true}).click();
  await expect(page.locator('[data-ticket-administrator-source]')).toBeVisible();
  await expect(page.locator('[data-ticket-administrator-source]')).toContainText('仍須符合原票券使用條件');
  await page.locator('#closeTicketModal').click();
  await ordinary.getByRole('button',{name:'查看適用條件'}).click();
  await expect(page.locator('[data-ticket-administrator-source]')).toBeHidden();
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
});


test('AC-EVENT-PREVIEW-004: unissued higher-tier preview is visible but cannot be redeemed or transferred',async({page})=>{
  const errors=[];page.on('pageerror',(error)=>errors.push(error.message));
  await page.goto(base+'/');
  await page.waitForFunction(()=>typeof window.__realtime==='function');
  await page.evaluate(async()=>{
    const reference=window.__offers.find(offer=>offer.ticket.eventTicketId==='GOLD');
    window.__offers.push({
      ...reference,
      ticket:{...reference.ticket,eventTicketId:'PREVIEW',title:'尚未領取的白金限定券',allowedTierLabels:['白金會員']},
      claim:null,locked:true,tierEligible:false,lockReason:'需符合白金會員',
      canClaim:false,canUse:false,eligibleBookings:[]
    });
    await window.__realtime();
  });
  const available=page.locator('#eventList .event-offer-group--available');
  const locked=page.locator('#eventList .event-offer-group--locked');
  await expect(locked.locator('.event-ticket')).toHaveCount(3);
  await expect(locked).toContainText('尚未領取的白金限定券');
  await expect(available).not.toContainText('尚未領取的白金限定券');
  const card=locked.locator('.event-ticket').filter({hasText:'尚未領取的白金限定券'});
  await expect(card.getByRole('button',{name:'查看適用條件'})).toBeVisible();
  await expect(card.getByRole('button',{name:'使用票券'})).toHaveCount(0);
  await expect(card.getByRole('button',{name:'轉贈好友'})).toHaveCount(0);
  await card.getByRole('button',{name:'查看適用條件'}).click();
  await expect(page.locator('#ticketModalStatus')).toContainText('白金會員');
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
  expect(errors).toEqual([]);
});

for (const width of [390, 1280]) {
  test('AC-TICKET-STYLE-001..003: legacy custom HEX cannot override tier card styles in ticket list or detail at '+width+'px', async ({page}) => {
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    await page.setViewportSize({width,height:850});
    await page.goto(base+'/');
    const gold = page.locator('.event-offer-group--locked .event-ticket').filter({hasText:'金級限定券'});
    const active = page.locator('.event-offer-group--available .event-ticket').filter({hasText:'一般可用券'});
    await expect(gold).toHaveAttribute('data-tier-card-style','gold');
    await expect(active).toHaveAttribute('data-tier-card-style','sunset');
    for (const [card,bg] of [[gold,'rgb(69, 50, 14)'],[active,'rgb(84, 38, 31)']]) {
      const colors = await card.evaluate(el=>({
        background:getComputedStyle(el).backgroundColor,
        title:getComputedStyle(el.querySelector('h3')).color,
        description:getComputedStyle(el.querySelector('.event-ticket-description')).color
      }));
      expect(colors.background).toBe(bg);
      expect(colors.title).toBe('rgb(253, 247, 237)');
      expect(colors.description).not.toBe('rgb(227, 227, 227)');
    }
    await gold.getByRole('button',{name:'查看適用條件'}).click();
    let modal=page.locator('#ticketModal .ticket-modal-card');
    await expect(modal).toHaveAttribute('data-tier-card-style','gold');
    await expect(modal).toHaveCSS('background-color','rgb(69, 50, 14)');
    await expect(page.locator('#ticketModalAction')).toBeDisabled();
    await page.locator('#closeTicketModal').click();
    await active.getByRole('button',{name:'使用票券'}).click();
    await expect(modal).toHaveAttribute('data-tier-card-style','sunset');
    await expect(modal).toHaveCSS('background-color','rgb(84, 38, 31)');
    // Ticket identity is independent of global dark/light UI appearance.
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    await expect(active).toHaveCSS('background-color','rgb(84, 38, 31)');
    await expect(modal).toHaveCSS('background-color','rgb(84, 38, 31)');
    expect(errors).toEqual([]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)).toBe(false);
  });
}

test('AC-TICKET-STYLE-004: unsafe/missing style keys fail closed and modal never keeps a previous ticket theme', async ({page}) => {
  await page.goto(base+'/');
  const active=page.locator('.event-offer-group--available .event-ticket').filter({hasText:'一般可用券'});
  await active.getByRole('button',{name:'使用票券'}).click();
  await expect(page.locator('#ticketModal .ticket-modal-card')).toHaveAttribute('data-tier-card-style','sunset');
  await page.locator('#closeTicketModal').click();
  await page.evaluate(async()=>{
    window.__offers=window.__offers.map(offer=>offer.ticket.eventTicketId==='GOLD'
      ? {...offer,ticket:{...offer.ticket,tierStyleKey:'url(javascript:alert(1))'}}
      : offer);
    await window.__realtime();
  });
  const gold=page.locator('.event-offer-group--locked .event-ticket').filter({hasText:'金級限定券'});
  await expect(gold).not.toHaveAttribute('data-tier-card-style',/.+/);
  await gold.getByRole('button',{name:'查看適用條件'}).click();
  await expect(page.locator('#ticketModal .ticket-modal-card')).not.toHaveAttribute('data-tier-card-style',/.+/);
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
});

test('AC-TICKET-STYLE-007: old used claim detail inherits lowest eligible tier instead of its former custom HEX', async ({page}) => {
  await page.goto(base+'/');
  await page.waitForFunction(()=>typeof window.__realtime==='function');
  await page.evaluate(async()=>{
    window.__history=[{
      ticket:{eventTicketId:'OLD-SILVER',title:'歷史銀級票卷',
        description:'保留使用時的票卷內容',ticketType:'coupon',
        tierStyleKey:'platinum',accent:'#e3e3e3',accentMode:'lowest_tier',
        allowedTierKeys:['silver','gold'],startsOn:'2026-11-01',endsOn:'2026-12-31'},
      claim:{claimId:'HISTORY-SILVER',status:'used',usedAt:'2026-11-29T09:00:00Z'},
      availability:'used',tierEligible:true,canUse:false,history:true
    }];
    await window.__realtime();
  });
  const button=page.locator('#usedTicketList .event-history-button').filter({hasText:'歷史銀級票卷'});
  await expect(button).toBeVisible();
  await button.click();
  const modal=page.locator('#ticketModal .ticket-modal-card');
  await expect(modal).toHaveAttribute('data-tier-card-style','platinum');
  await expect(modal).toHaveCSS('background-color','rgb(56, 65, 78)');
  await expect(page.locator('#ticketModalAction')).toBeDisabled();
});
