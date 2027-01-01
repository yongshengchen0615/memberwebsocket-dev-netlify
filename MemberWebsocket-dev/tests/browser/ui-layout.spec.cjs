const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {startFixture}=require('./admin-fixture.cjs');
const root=path.resolve(__dirname,'../..');let server,base,admin;
const surfaces=['member','points','event','calendar','booking'];
const item={kind:'points',id:'R1',selectionId:'PT-1',selectable:true,title:'全身舒緩優惠券・長名稱換行測試',cardId:'CARD-1',cardTitle:'身體舒緩集點卡・來源名稱換行測試',pointCost:5,pointBalance:10,statusLabel:'可使用',conditionLabel:'預約項目限制：不限',endsOn:'2099-12-31'};
test.beforeAll(async()=>{
 admin=await startFixture();server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost'),surface=u.pathname.split('/')[1];
  if(surfaces.includes(surface)&&u.pathname===`/${surface}/`){
   let html=fs.readFileSync(path.join(root,surface,'index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
   const scripts=['ui-components.js','dialog-accessibility.js',...(surface==='member'?['qr-scan-dialog.js','member/member-growth.js','member/member-friends.js']:surface==='booking'?['event-ticket-ui.js','booking/booking-benefits.js','booking/booking-accessible.js']:surface==='points'?['points/pointcard-ticket-overview.js']:[])];
   html=html.replace('</body>',`<script src="/layout-fixture.js?surface=${surface}"></script>`+scripts.map(s=>`<script src="/${s}"></script>`).join('')+'</body>');
   res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;
  }
  if(u.pathname==='/layout-fixture.js'){
   const v=u.searchParams.get('surface');res.writeHead(200,{'Content-Type':'text/javascript'});res.end(`
    const profile={lineUserId:'QA-layout',memberCode:'MEMBER-00001',inviteCode:'AAAA000000',profileComplete:true};
    const config={supabaseUrl:location.origin,supabasePublishableKey:'fixture',business:'shop-fixture'};window.layoutCalls=[];
    const request=async(_c,_t,_k,action,payload)=>{layoutCalls.push({action,payload});return action.endsWith('list')?{friends:[{memberCode:'FRIEND-00002',displayName:'陳○',status:'accepted'}]}:action.endsWith('lookup')?{memberCode:'FRIEND-00002',displayName:'陳○'}:{status:'pending'};};
    window.MemberSystem={getSession:()=>({config,idToken:'fixture'}),request};window.fetch=async(_u,o)=>({ok:true,json:async()=>({ok:true,data:o?await request(null,null,null,JSON.parse(o.body).action||'settings',{}):{}})});
    if('${v}'==='booking')window.BookingSystem={getSession:()=>({config,idToken:'fixture'}),bookingBenefits:async()=>({items:[${JSON.stringify(item)}]})};window.BookingReceipts={refresh:async()=>{},openAccessible(){}};
    window.addEventListener('DOMContentLoaded',async()=>{
     document.getElementById('loadingView')?.classList.add('hidden');document.getElementById('${v}View').classList.remove('hidden');document.documentElement.dataset.theme=new URL(location.href).searchParams.get('theme');
     document.querySelector('.account-menu>span')?.replaceChildren('測試會員・長姓名排版驗證');
     if('${v}'==='member')window.dispatchEvent(new CustomEvent('member-profile-ready',{detail:{profile}}));
     if('${v}'==='booking'){
      // Mirror the first booking participant card.
      const firstCard=document.createElement('div');firstCard.id='participantCardList';
      firstCard.innerHTML='<details class="participant-card" data-participant-index="0" open><div class="participant-card-body"><label class="participant-technician-field"><span>預約技師</span><select><option value="">現場安排</option></select></label></div></details>';
      document.querySelector('.service-picker-fieldset')?.before(firstCard);
      window.dispatchEvent(new CustomEvent('booking:member-loaded',{detail:{profile}}));BookingBenefits.start(config,'fixture');
      document.getElementById('appointmentPanel').classList.remove('hidden');
     }
     if('${v}'==='points'){
      await PointCardTicketOverview.initialize({config,idToken:'fixture'});PointCardTicketOverview.renderSnapshot({cards:[{cardId:'CARD-1',title:'身體舒緩集點卡・來源名稱換行測試',stamps:10,status:'active',expiryMode:'unlimited',rewards:[{thresholdStamps:5,rewardTitle:'全身舒緩優惠券・長名稱換行測試'}]}],cardDetails:{'CARD-1':{tickets:[{ticketId:'PT-1',ticketType:'coupon',ticketTitle:'全身舒緩優惠券・長名稱換行測試',ticketDescription:'完成服務後由店員核對使用條件。',usageMethod:'向店員出示票券',thresholdStamps:5,status:'available',eligibleBookings:[{bookingId:'BOOK-1'}]}]}}});
     }
    });`);return;
  }
  const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(fs.readFileSync(file));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{await admin.close();await new Promise(r=>server.close(r));});
async function fits(locator){const b=await locator.evaluate(el=>{const rect=el.getBoundingClientRect(),style=getComputedStyle(el);return {left:rect.left,right:rect.right,view:innerWidth,overflow:el.scrollWidth-el.clientWidth,clipsOverflow:['hidden','clip'].includes(style.overflowX)};});expect(b.left).toBeGreaterThanOrEqual(-1);expect(b.right).toBeLessThanOrEqual(b.view+1);if(!b.clipsOverflow)expect(b.overflow).toBeLessThanOrEqual(1);}
async function capture(target,info,name,options={}){const file=info.outputPath(name+'.png');await target.screenshot({...options,animations:'disabled',path:file});await info.attach(name,{path:file,contentType:'image/png'});}
for(const width of [320,390,768,844,1280])for(const theme of ['light','dark'])test(`shared layouts ${width} ${theme}`,async({page},info)=>{
 const height=width===844?390:width===768?1024:900;
 await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:'reduce'});await page.route('https://**',r=>r.abort());const errors=[];page.on('pageerror',e=>errors.push(e.message));let ticketStyle;
 for(const surface of surfaces){
  await page.goto(`${base}/${surface}/?theme=${theme}`);await expect(page.locator(`#${surface}View`)).toBeVisible();await fits(page.locator('.topbar'));
  // AC-031: the monthly disclosure stays visible on every member page.
  if(surface==='member')await expect(page.locator('#membershipProgress')).toBeVisible();
  else await expect(page.locator('#membershipProgress')).toBeHidden();
  await expect(page.locator('[data-member-monthly-tier-widget]')).toBeVisible();
  await expect(page.locator('[data-member-monthly-tier-widget] summary')).toContainText('本月階級優惠');
  if(surface==='member'){
   await expect(page.locator('#membershipProgress .membership-progress-kicker')).toHaveCount(0);
   const tierContrast=await page.locator('#membershipProgressTitle').evaluate(el=>{
    const card=el.closest('.membership-progress');
    const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const fg=lum(getComputedStyle(el).color),bg=lum(getComputedStyle(card).backgroundColor);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
   });
   expect(tierContrast,'membership loading card '+theme+' '+width).toBeGreaterThanOrEqual(4.5);
   await expect(page.locator('#openMemberFriends')).toBeVisible();
   await expect(page.locator('#memberFriendsModal')).toBeHidden();
   await page.locator('#openMemberFriends').click();
   await expect(page.locator('#memberFriendsModal')).toBeVisible();
   await fits(page.locator('#memberFriendsModal'));
   await page.keyboard.press('Escape');
   await expect(page.locator('#memberFriendsModal')).toBeHidden();
   await expect(page.locator('#openMemberReferral')).toHaveCount(0);await page.evaluate(()=>window.MemberReferral.openFromLink('QA-0002'));await expect(page.locator('#memberReferralModal')).toBeVisible();await expect(page.locator('#memberReferralOwnCode')).toHaveCount(0);await expect(page.locator('#memberReferralForm')).toBeVisible();
   await expect(page.locator('#memberReferralShare')).toHaveCount(0);await expect(page.locator('#scanMemberReferralQr')).toHaveCount(0);await expect(page.locator('#memberReferralInviteCode')).toBeVisible();await capture(page.locator('#memberReferralModal .member-referral-dialog'),info,`referral-${width}-${theme}`);await page.keyboard.press('Escape');expect(await page.locator('.app-shell').evaluate(e=>e.inert)).toBe(false);
  }
  if(surface==='booking'){
   // The booking flow is self-service only; its inline benefits still fit.
   await expect(page.locator('#bookingBenefits')).toBeHidden();
   await expect(page.locator('#friendBookingRecipient, #bookingRecipientActions, #refreshFriends, #openBookingFriends, #bookingRecipientHelp')).toHaveCount(0);
   await page.locator('#appointmentPanel #bookingBenefits').evaluate(el=>{el.hidden=false;});
   await expect(page.locator('#bookingBenefits')).toBeVisible();
   const introContrast=await page.locator('.booking-benefits-title').evaluate(el=>{
    const fg=getComputedStyle(el).color,bg=getComputedStyle(el.closest('#bookingBenefits')).backgroundColor;
    const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const a=lum(fg),b=lum(bg);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
   });
   expect(introContrast,'booking offer instructions in '+theme+' '+width).toBeGreaterThanOrEqual(4.5);
  }
  if(surface==='points'||surface==='booking'){
   const card=page.locator(surface==='booking'?'#bookingBenefitsList .ui-ticket':'#pointsView .ui-ticket').first();await expect(card).toBeVisible();await fits(card);
   if(surface==='booking'){
    await expect(card.locator('.booking-benefit-name')).toHaveText(item.title);
    await expect(card.locator('input[type="checkbox"]')).toHaveCount(1);
    await expect(card.locator('.is-source, .is-cost')).toHaveCount(0,'inline booking offers must not show full ticket details');
    const hitArea=await card.locator('label').evaluate(el=>el.getBoundingClientRect().height);
    expect(hitArea).toBeGreaterThanOrEqual(48);
   }else{
    await expect(card.locator('.is-source')).toContainText(item.cardTitle);await expect(card.locator('.is-cost')).toContainText('5 點');
   }
   const style=await card.evaluate(e=>{const s=getComputedStyle(e);return {background:s.backgroundColor,color:s.color,radius:s.borderRadius,padding:s.padding};});if(surface==='points')ticketStyle=style;else expect(style.background).toBeTruthy();
   if(surface==='booking'){
    await page.locator('input[data-booking-benefit-id="PT-1"]').check();
    expect(await card.evaluate(el=>getComputedStyle(el).backgroundImage)).toContain('linear-gradient');
    expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([{kind:'points',id:'PT-1'}]);
    expect(await page.evaluate(()=>layoutCalls.some(c=>/create|redeem|bind/.test(c.action)))).toBe(false);
    await capture(page.locator('#bookingBenefits'),info,`booking-offers-${width}-${theme}`);
    await page.locator('#bookingBenefits').evaluate(el=>{el.hidden=true;});
    await capture(page.locator('.booking-selection-modal-card'),info,`booking-selection-${width}-${theme}`);
    await page.locator('#appointmentPanel').evaluate(e=>e.classList.add('hidden'));await page.locator('#bookingAccessibleToggle').click();await expect(page.locator('#bookingAccessiblePanel .ui-ticket')).toBeVisible();await fits(page.locator('#bookingAccessiblePanel'));await expect(page.locator('#bookingAccessiblePanel .is-cost')).toContainText('5 點');
   }
  }
  await page.evaluate(()=>scrollTo(0,0));expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await capture(page,info,`${surface}-${width}-${theme}`,{fullPage:true});
 }
 await page.goto(admin.base+'/admin/?run='+info.testId);await expect(page.locator('#adminView')).toBeVisible();await expect(page.locator('#syncStatus')).toContainText('已完整同步');await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
 await expect(page.locator('#operationsHubTab, #operationsHubPanel')).toHaveCount(0);
 await expect(page.locator('#bookingTab')).toHaveCount(1);
 expect(await page.locator('#adminView .surface-nav > button[role="tab"]').evaluateAll(nodes=>nodes.map(node=>node.id)))
  .toEqual(['membersTab','cardsTab','eventsTab','calendarTab','bookingTab','technicianTab','lineSettingsTab','clientPageTitleTab']);
 for(const id of ['membersTab','cardsTab','eventsTab','calendarTab','bookingTab']){
  const tab=page.locator('#'+id);await expect(tab).toBeVisible();await tab.click();await expect(tab).toHaveAttribute('aria-selected','true');await expect(page.locator('#'+await tab.getAttribute('aria-controls'))).toBeVisible();
  if(id==='bookingTab')await expect(page.locator('#bookingAdminSyncStatus')).toContainText('已同步');
  await fits(page.locator('#adminView>.topbar'));expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await capture(page,info,`admin-${id}-${width}-${theme}`,{fullPage:true});
 }
 expect(admin.sessions.get(info.testId).unexpected).toEqual([]);expect(errors).toEqual([]);
});


/* AC-AR-001–005: isolated Chromium layout/interaction verification across
 * narrow phones, portrait tablets, laptops and desktops; no real tenant data. */
for (const {width, height} of [
  {width:320,height:700}, {width:390,height:844}, {width:768,height:1024},
  {width:1024,height:768}, {width:1440,height:900},
]) for (const theme of ['light','dark']) {
  test('general admin adaptive shell '+width+'x'+height+' '+theme,async({page},info)=>{
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.route('https://**',route=>route.abort());
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(admin.base+'/admin/?run='+info.testId);
    await expect(page.locator('#adminView')).toBeVisible();
    await expect(page.locator('#syncStatus')).toContainText('已完整同步');
    await page.evaluate(next=>document.documentElement.dataset.theme=next,theme);
    const nav=page.locator('#adminView > .surface-nav');
    await expect(nav).toHaveAttribute('aria-describedby','adminNavScrollHint');
    const scroll=await nav.evaluate(el=>({
      x:getComputedStyle(el).overflowX, full:el.scrollWidth, visible:el.clientWidth,
    }));
    if(width<=1100)expect(scroll.x).toBe('auto');
    if(width<=760){
      await expect(page.locator('#adminNavScrollHint')).toBeVisible();
      expect(scroll.full).toBeGreaterThan(scroll.visible);
      await nav.evaluate(el=>el.scrollTo({left:el.scrollWidth,behavior:'instant'}));
      await expect.poll(()=>nav.evaluate(el=>Math.round(el.scrollLeft))).toBe(scroll.full-scroll.visible);
      await page.locator('#bookingTab').click();
      await expect(page.locator('#bookingPanel')).toBeVisible();
    }else await expect(page.locator('#adminNavScrollHint')).toBeHidden();
    const stats=page.locator('#adminView > .stats-row');
    if(width<=760){
      const bounds=await stats.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(-1);
      expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);
    }else{
      await expect(page.locator('#adminStatsScrollHint')).toBeHidden();
      await fits(stats);
      expect(await stats.evaluate(el=>getComputedStyle(el).display)).toBe('grid');
    }
    const regions=['#adminView > .topbar'];
    for(const region of regions)await fits(page.locator(region));
    // Swipeable navigation may overflow internally, but must stay inside the viewport.
    const navBounds=await nav.boundingBox();
    expect(navBounds.x).toBeGreaterThanOrEqual(-1);
    expect(navBounds.x+navBounds.width).toBeLessThanOrEqual(width+1);
    for(const [tab,panel,editor] of [
      ['cardsTab','cardsPanel','.card-workspace'],
      ['eventsTab','eventsPanel','.event-ticket-workspace'],
      ['calendarTab','calendarPanel','.calendar-workspace'],
      ['membersTab','membersPanel','.table-wrap'],
      ['bookingTab','bookingPanel','#bookingAdminPanel'],
    ]){
      await page.locator('#'+tab).click();
      await expect(page.locator('#'+tab)).toHaveAttribute('aria-selected','true');
      await expect(page.locator('#'+panel)).toBeVisible();
      if(tab==='membersTab'){
        await expect(page.locator('#membersPanel .table-wrap').first()).toHaveAttribute('tabindex','0');
      }
      if(editor!=='#bookingAdminPanel'){
        const target=page.locator('#'+panel+' '+editor).first();
        const bounds=await target.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(-1);
        expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);
        if(editor!=='.table-wrap')await fits(target);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),
        tab+' must not cause page-wide horizontal overflow at '+width).toBe(true);
    }
    expect(admin.sessions.get(info.testId).unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
}

// AC-001: the stats themselves respond to a touch swipe, not only the management tabs.
for(const [width,theme] of [[320,'light'],[390,'dark']]) {
  test.describe('operations stats touch '+width+' '+theme,()=>{
    test.use({viewport:{width,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    test('swipe from 會員總數 to 今日新增點數 and back',async({page},info)=>{
      await page.route('https://**',route=>route.abort());
      await page.goto(admin.base+'/admin/?run='+info.testId);
      await expect(page.locator('#syncStatus')).toContainText('已完整同步');
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      const row=page.locator('#adminView > .stats-row');
      await expect(row.locator('.stat-label')).toHaveText(['會員總數','啟用會員','進行中集點卡','進行中活動票券','今日新增點數']);
      await expect(row.locator('#memberCount')).toHaveText('3');
      await expect(row.locator('#activeCardCount')).toHaveText('2');
      await expect(row.locator('#memberCount')).toBeInViewport();
      await expect(row.locator('#todayEntryCount')).not.toBeInViewport();
      await expect(page.locator('#adminStatsScrollHint')).toBeVisible();
      await row.scrollIntoViewIfNeeded();
      const bounds=await row.boundingBox(), client=await page.context().newCDPSession(page);
      async function swipe(from,to) {
        const y=Math.floor(bounds.y+bounds.height/2);
        const point=x=>({touchPoints:[{x:Math.floor(x),y}]});
        await client.send('Input.dispatchTouchEvent',{type:'touchStart',...point(from)});
        for(let step=1;step<=10;step++)await client.send('Input.dispatchTouchEvent',{type:'touchMove',...point(from+(to-from)*step/10)});
        await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }
      const left=bounds.x+20,right=bounds.x+bounds.width-20;
      for(let i=0;i<4;i++)await swipe(right,left);
      await expect(row.locator('#todayEntryCount')).toBeInViewport({ratio:1});
      await expect(row.locator('#memberCount')).not.toBeInViewport();
      for(let i=0;i<4;i++)await swipe(left,right);
      await expect(row.locator('#memberCount')).toBeInViewport({ratio:1});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
      await expect(page.locator('#membersTab')).toHaveAttribute('aria-selected','true');
    });
  });
}

/* AC-AR-006: exercise the production banner builder and stylesheet in Chromium,
 * including a long merchant name, without real tenants or external services. */
for (const width of [320,390,760,1280]) {
  test('merchant approved banner adapts without clipping at '+width+'px',async({page},info)=>{
    await page.setViewportSize({width,height:844});
    await page.route('https://**',route=>route.abort());
    await page.goto(admin.base+'/admin/?run='+info.testId);
    await expect(page.locator('#adminView')).toBeVisible();
    await expect(page.locator('#syncStatus')).toContainText('已完整同步');
    await page.evaluate(()=>{
      document.getElementById('businessWorkspaceStatus')?.remove();
      window.BusinessWorkspace.apply({
        business:{name:'經絡工程師測試｜極長商家名稱與英文 BRAND-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789'},
        features:{membership:true,points:true,events:true,calendar:true,booking:true,frontdesk:true},
      });
    });
    const status=page.locator('#adminView > #businessWorkspaceStatus');
    const back=status.locator('a[data-business-switch]');
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute('role','status');
    await expect(status.locator('span')).toContainText('審核已通過');
    await expect(back).toHaveAttribute('href','/admin/');
    await expect(back).toHaveText('返回我的商家');
    const layout=await status.evaluate(node=>{
      const bounds=el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
      return {
        mode:getComputedStyle(node).display,
        card:bounds(node),
        message:bounds(node.querySelector(':scope > span')),
        action:bounds(node.querySelector(':scope > a[data-business-switch]')),
        documentWidth:document.documentElement.scrollWidth,
        viewport:innerWidth,
      };
    });
    expect(layout.card.left).toBeGreaterThanOrEqual(-1);
    expect(layout.card.right).toBeLessThanOrEqual(width+1);
    expect(layout.action.height).toBeGreaterThanOrEqual(44);
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewport+1);
    if(width<=760){
      expect(layout.mode).toBe('grid');
      expect(layout.action.top).toBeGreaterThanOrEqual(layout.message.bottom+4);
      expect(layout.action.width).toBeGreaterThanOrEqual(layout.card.width-40);
    }else{
      expect(layout.mode).toBe('flex');
      expect(layout.action.left).toBeGreaterThanOrEqual(layout.message.right);
    }
    await capture(status,info,'merchant-approved-banner-'+width);
  });
}

/* Visual regression: compact booking rows must retain all ten tier colours
   used on the source ticket/calendar pages, without reinstating full cards. */
test('AC-BOOK-PALETTE: compact modal rows match all ten source palettes in light and dark themes', async ({page}) => {
  const styles=['forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry'];
  await page.setViewportSize({width:390,height:844});
  await page.route('https://**',route=>route.abort());
  for(const theme of ['light','dark']){
    await page.goto(base+'/event/?theme='+theme);
    const eventStyles=await page.evaluate(keys=>{
      const card=document.createElement('article');
      card.className='event-ticket';
      card.innerHTML='<h3>活動票券</h3>';
      document.getElementById('eventView').append(card);
      return keys.map(key=>{
        card.dataset.tierCardStyle=key;
        const style=getComputedStyle(card);
        return {key,background:style.backgroundColor,
          title:getComputedStyle(card.querySelector('h3')).color,
          accent:style.getPropertyValue('--ticket-card-accent').trim()};
      });
    },styles);

    await page.goto(base+'/calendar/?theme='+theme);
    const activityStyles=await page.evaluate(keys=>{
      const card=document.createElement('article');
      card.className='calendar-detail-item is-tier-style';
      card.innerHTML='<div class="calendar-detail-item-heading"><h4>階級活動</h4></div>';
      document.getElementById('calendarView').append(card);
      return keys.map(key=>{
        card.dataset.tierCardStyle=key;
        const style=getComputedStyle(card);
        return {key,background:style.backgroundColor,
          title:getComputedStyle(card.querySelector('h4')).color,
          accent:style.getPropertyValue('--tier-card-accent').trim()};
      });
    },styles);

    await page.goto(base+'/booking/?theme='+theme);
    await page.evaluate(()=>{
      window.BookingSystem.bookingBenefits=async()=>({
        items:[
          {kind:'calendar',id:'ACT',title:'階級活動',tierStyleKey:'forest',selectable:false},
          {kind:'event',id:'TKT',selectionId:'CLAIM',title:'活動票券',tierStyleKey:'forest',selectable:true}
        ],
        eventTicketMaxPerDay:1,pointTicketMaxPerRedemption:1
      });
      window.BookingBenefits.syncNow();
      document.getElementById('appointmentPanel').classList.remove('hidden');
      document.getElementById('bookingBenefits').hidden=false;
    });
    const activity=page.locator('#bookingBenefitsList .booking-benefit[data-benefit-kind="calendar"]');
    const ticket=page.locator('#bookingBenefitsList .booking-benefit[data-benefit-kind="event"]');
    await expect(activity).toHaveCount(1);
    await expect(ticket).toHaveCount(1);
    await expect(activity).not.toHaveClass(/ui-ticket/);
    await expect(ticket).not.toHaveClass(/ui-ticket/);
    await expect(ticket).toHaveClass(/event-ticket/);
    await expect(activity.locator('input')).toHaveCount(0);
    await expect(ticket.locator('input[type="checkbox"]')).toHaveCount(1);
    await expect(activity.locator('.booking-benefit-name')).toHaveText('階級活動');
    await expect(ticket.locator('.booking-benefit-name')).toHaveText('活動票券');
    await expect(ticket.locator('.event-ticket-head, .event-ticket-description, .booking-benefit-condition')).toHaveCount(0);

    const bookingStyles=await page.evaluate(keys=>{
      const ticket=document.querySelector('#bookingBenefitsList .booking-benefit[data-benefit-kind="event"]');
      const activity=document.querySelector('#bookingBenefitsList .booking-benefit[data-benefit-kind="calendar"]');
      return keys.map(key=>{
        ticket.dataset.tierCardStyle=key;
        activity.dataset.tierCardStyle=key;
        const sample=card=>{
          const style=getComputedStyle(card);
          return {key,background:style.backgroundColor,
            title:getComputedStyle(card.querySelector('.booking-benefit-name')).color,
            accent:style.getPropertyValue('--ticket-card-accent').trim()};
        };
        return {ticket:sample(ticket),activity:sample(activity)};
      });
    },styles);
    for(let index=0;index<styles.length;index++){
      expect(bookingStyles[index].ticket,'ticket '+theme+' '+styles[index]).toEqual(eventStyles[index]);
      expect(bookingStyles[index].activity,'activity '+theme+' '+styles[index]).toEqual(activityStyles[index]);
    }
    await expect(ticket.locator('.booking-benefit-select')).toBeVisible();
    const touchHeight=await ticket.locator('.booking-benefit-select').evaluate(node=>node.getBoundingClientRect().height);
    expect(touchHeight,'booking touch target '+theme).toBeGreaterThanOrEqual(48);
    await ticket.locator('input[data-booking-benefit-id="CLAIM"]').check();
    expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([{kind:'event',id:'CLAIM'}]);
  }
});

for (const [width,theme] of [[320,'light'],[390,'dark'],[1280,'light']]) {
 test(`client display settings keep title and version controls readable at ${width}px ${theme}`,async({page})=>{
  await page.setViewportSize({width,height:900});
  const full=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
  const markup=full.match(/<section id="clientPageTitleShortcut"[\s\S]*?<\/section>/)?.[0];
  expect(markup).toBeTruthy();
  await page.route(base+'/client-display-fixture',route=>route.fulfill({contentType:'text/html',
   body:`<!doctype html><html lang="zh-Hant" data-theme="${theme}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="/admin/styles.css"><link rel="stylesheet" href="/theme.css">
    <main>${markup}</main><script src="/admin/client-title-shortcut.js"></script></html>`}));
  const calls=[];
  const tenant={slug:'fixture-shop',name:'測試商家',status:'active',version:2,siteTitle:null,
   clientVersionVisibility:{membership:true,points:true,events:true,calendar:true,booking:false},
   clientVersionFeatures:['membership','points','calendar','booking']};
  await page.route('https://title-fixture.example/functions/v1/platform-api',async route=>{
   const headers={'access-control-allow-origin':base,'access-control-allow-headers':'apikey,content-type',
    'access-control-allow-methods':'POST,OPTIONS'};
   if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
   const body=route.request().postDataJSON();
   calls.push(body);
   const data=body.action==='platform.settings.access'?{permissions:{clientPageTitle:true},tenant}:
    {tenant:{...tenant,version:3,siteTitle:body.title,clientVersionVisibility:{...tenant.clientVersionVisibility,...body.versionVisibility}}};
   return route.fulfill({headers,json:{ok:true,data}});
  });
  await page.goto(base+'/client-display-fixture');
  const pane=page.locator('#clientPageTitleShortcut');
  await page.evaluate(()=>window.ClientPageTitleShortcut.sync({
   productizedAdmin:true,business:'fixture-shop',supabaseFunctionUrl:'https://title-fixture.example/functions/v1/api',
   supabasePublishableKey:'fixture-key'},'fixture-token'));
  await pane.evaluate(el=>{el.hidden=false;el.classList.remove('hidden');});
  const name=pane.getByRole('textbox',{name:'顯示名稱'});
  await expect(name).toBeEnabled();
  await expect(pane.getByRole('group',{name:'各頁面的版本號'})).toBeVisible();
  await expect(pane.getByRole('checkbox',{name:'活動票券'})).toHaveCount(0);
  const booking=pane.getByRole('checkbox',{name:'預約'});
  await expect(booking).not.toBeChecked();
  const card=booking.locator('..');
  await expect(card.getByText('已隱藏')).toBeVisible();
  await booking.focus();
  await page.keyboard.press('Space');
  await expect(booking).toBeChecked();
  await expect(card.getByText('顯示中')).toBeVisible();
  expect((await card.boundingBox()).height).toBeGreaterThanOrEqual(44);
  const title='手技保養與預約'.repeat(7);
  await name.fill(title);
  await expect(pane.locator('#clientPageTitlePreview')).toHaveText(title+'｜預約');
  for(const selector of ['.client-display-title-grid','.client-display-preview','.client-display-options','.client-display-actions']){
   await fits(pane.locator(selector));
  }
  const save=pane.getByRole('button',{name:'儲存用戶端設定'});
  if(width<660) expect(Math.abs((await save.boundingBox()).width-(await pane.locator('.client-display-actions').boundingBox()).width)).toBeLessThan(2);
  expect(calls.filter(c=>c.action==='platform.settings.access')).toHaveLength(1);
  await save.click();
  await expect(pane.locator('#clientPageTitleStatus')).toContainText('已儲存');
  const changes=calls.filter(c=>c.action!=='platform.settings.access');
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({title,versionVisibility:{booking:true}});
 });
}
