const {test,expect}=require('playwright/test');const http=require('node:http');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'../..');let server,base;const fixtures=new Map();
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/functions/v1/platform-api'&&req.method==='POST'){
   let raw='';req.on('data',chunk=>{raw+=chunk;});req.on('end',()=>{
    const request=JSON.parse(raw);
    const scoped=request.action==='platform.business.public'&&request.feature==='booking'&&
      ['fixture-tour-benefits','fixture-tour-no-benefits'].includes(request.business);
    if(!scoped){res.writeHead(403,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false}));return;}
    const points=request.business==='fixture-tour-benefits';
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,data:{
      business:request.business,name:'QA 預約商家',features:{booking:true,membership:true,points,events:false,calendar:false},line:{}
    }}));
   });return;
  }
  if(['/member/','/points/','/event/','/calendar/','/booking/'].includes(url.pathname)){
   const surface=url.pathname.slice(1,-1);let html=fs.readFileSync(path.join(root,surface,'index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(' data-native-tutorial',''); // retired presentation-only fixture; native release tests load actual adapters
   const fixture=`window.p2Calls=[];window.p2Friends=[{memberCode:'BBBB',displayName:'王○',status:'pending',incoming:true}];const config={supabaseUrl:location.origin,supabaseFunctionUrl:location.origin+'/functions/v1/api',supabasePublishableKey:'fixture',business:'shop-fixture'};
    async function request(c,t,k,action,payload={}){p2Calls.push({action,payload});if(action==='member.received-bookings.list')return {bookings:[{bookingDate:'2026-12-01',startTime:'09:30',statusLabel:'已完成'}]};if(action.endsWith('list'))return {friends:p2Friends};if(action.endsWith('lookup'))return {memberCode:'CCCC',displayName:'陳○'};if(action.endsWith('accept'))p2Friends[0].status='accepted';if(action.endsWith('block'))p2Friends[0].status='blocked';if(action.endsWith('remove'))p2Friends=[];return {status:'pending'};}
    window.MemberSystem={getSession:()=>({config,idToken:'fixture'}),request};${surface==='booking'?'window.BookingSystem={getSession:()=>({config,idToken:"fixture"})};window.fetch=async(u,o)=>({ok:true,json:async()=>({ok:true,data:await request(null,null,null,JSON.parse(o.body).action,JSON.parse(o.body))})});':''}
    window.addEventListener('DOMContentLoaded',()=>setTimeout(async()=>{if('${surface}'==='booking')await BusinessContext.configure(config);document.getElementById('loadingView')?.classList.add('hidden');document.getElementById('${surface+'View'}').classList.remove('hidden');document.getElementById('bookingNotice')?.classList.remove('hidden');
    const grid=document.getElementById('calendarGrid');if(grid){grid.innerHTML='<button type="button">預約日期</button>';if('${surface}'==='booking'){grid.querySelector('button').addEventListener('click',()=>{document.getElementById('appointmentPanel').classList.remove('hidden');document.getElementById('bookingDate').value='2026-12-25';const picker=document.getElementById('servicePicker');picker.innerHTML='<button type="button">腳底40分鐘</button>';picker.querySelector('button').addEventListener('click',()=>{document.getElementById('selectionSummary').classList.remove('hidden');});});}}
    const events=document.getElementById('eventList');if(events){events.innerHTML='<article class="event-ticket"><h3>QA 活動票券</h3><button type="button">查看並使用</button></article>';events.querySelector('button').addEventListener('click',()=>document.getElementById('ticketModal').classList.remove('hidden'));}
    const profile={lineUserId:new URL(location.href).searchParams.get('account')||'QA-A',profileComplete:true,membershipRequired:false,memberCode:'AAAA',inviteCode:'AAAA000000'};
    window.dispatchEvent(new CustomEvent('${surface==='member'?'member-profile-ready':surface==='booking'?'booking:member-loaded':'p2-unused'}',{detail:{profile}}));window.dispatchEvent(new CustomEvent('user-tour:ready',{detail:{surface:'${surface}',profile}}));},0));`;
   fixtures.set(surface,fixture);html=html.replace('</body>',`${surface==='booking'?'<script src="/business-context.js"></script>':''}<script src="/p2-fixture.js?surface=${surface}"></script>${surface==='booking'?'<script src="/booking/booking-accessible.js"></script>':''}${surface==='member'?'<script src="/member/profile-birthday-edit.js"></script>':''}<script src="/user-practice.js"></script><script src="/user-tour.js"></script>${surface==='event'?'':''+(surface==='member'?'<script src="/member/member-growth.js"></script><script src="/member/member-friends.js"></script>':'')+'<script src="/qr-scan-dialog.js"></script><script src="/dialog-accessibility.js"></script>'}</body>`);
   res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;
  }
  if(url.pathname==='/p2-fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(fixtures.get(url.searchParams.get('surface')));return;}
  const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(fs.readFileSync(file));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(r=>server.close(r)));
test.beforeEach(async({page})=>page.route('https://**',r=>r.abort()));
async function advancePractice(page,visited=new Set(),limit=110){
 const panel=page.locator('#memberPractice');
 for(let i=0;i<limit&&await panel.isVisible();i++){
  const id=await panel.getAttribute('data-step');visited.add(id);
  if(id==='booking-time'&&await panel.locator('[data-field="benefit"]').isVisible())visited.add('inline-offers');
  for(const summary of await panel.locator('details:not([open]) > summary').all())await summary.click();
  if(await panel.locator('[data-field="otp"]').count())await panel.getByRole('button',{name:'發送簡訊驗證碼（模擬）'}).click();
  for(const field of await panel.locator('[data-field]').all()){
   if(!await field.isVisible())continue;
   if(await field.locator('[data-birthday-open]').count()){
    await field.locator('[data-birthday-open]').click();for(const [part,value] of [['month','06'],['day','15']])await field.locator('[data-date-part="'+part+'"]').selectOption(value);await field.locator('[data-birthday-confirm]').click();continue;
   }
   const c=field.locator('input');
   if(await c.count()){if(await c.getAttribute('type')==='checkbox')await c.check();else await c.fill({surname:'王',phone:'0912000000',reason:'練習修改會員資料',friendCode:'DEMO-002',amount:'2',otp:'123456',note:'練習'}[await field.getAttribute('data-field')]||'sample');}
   else if(await field.locator('select').count())await field.locator('select').selectOption({index:1});
   else await field.locator('button:not([hidden]):not(:disabled)').first().click();
  }
  await panel.locator('.member-practice-actions button').last().click();
 }
 await expect(panel).toBeHidden();return visited;
}
for(const surface of ['booking','event'])for(const [width,theme] of [[320,'light'],[390,'dark'],[768,'light'],[1280,'light'],[1280,'dark'],[1440,'dark']])test('tour '+surface+' '+width+' '+theme+' isolated modal fits and opt-out survives replay',async({page},info)=>{
 await page.setViewportSize({width,height:844});await page.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=theme),theme);
 await page.goto(base+'/'+surface+'/'+(surface==='booking'?'?business=fixture-tour-benefits':''));
 await expect(page.locator(surface==='event'?'#eventList .event-ticket button':'#bookingAccessibleToggle')).toBeVisible();await expect(page.locator('#memberTourDialog')).toBeHidden();
 await page.locator('#openMemberTour').evaluate(b=>b.click());await expect(page.locator('#memberTourDialog')).toBeVisible();
 await expect(page.locator('#memberTourTopics')).toHaveCount(0);await expect(page.locator('#memberTourDialog')).toHaveAttribute('role','dialog');await expect(page.locator('#memberTourDialog')).toHaveAttribute('aria-modal','true');
 expect(await page.evaluate(()=>(document.getElementById('app')||document.querySelector('.app-shell')).inert)).toBe(true);
 const box=await page.locator('#memberTourDialog').boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width+1);expect(box.y+box.height).toBeLessThanOrEqual(845);
 expect(await page.locator('#memberTourDialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await info.attach('tour-practice-layout',{body:await page.screenshot(),contentType:'image/png'});await page.locator('#memberTourSkip').click();await expect(page.locator('#openMemberTour')).toBeFocused();
 expect(await page.evaluate(()=>p2Calls.filter(c=>/claim|redeem|create|cancel|transfer|update/.test(c.action)))).toHaveLength(0);
 await page.reload();await expect(page.locator('#memberTourDialog')).toBeHidden();await page.locator('#openMemberTour').evaluate(b=>b.click());await expect(page.locator('#memberTourDialog')).toBeVisible();
 await page.keyboard.press('Escape');await expect(page.locator('#memberTourDialog')).toBeHidden();await page.reload();await expect(page.locator('#memberTourDialog')).toBeHidden();
 expect(await page.evaluate(()=>(document.getElementById('app')||document.querySelector('.app-shell')).inert)).toBe(false);
});
async function openMember(page,fragment=''){
 const key='member-tour:'+require('node:crypto').createHash('sha256').update('QA-A').digest('hex');
 await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({version:2,disabled:true,source:'explicit'})),key);
 await page.goto(base+'/member/'+fragment);
 await expect(page.locator('#memberView')).toBeVisible();
 await expect(page.locator('#openMemberFriends')).toBeVisible();
}

test('old friend link is inert; explicit member dialog loads and accepts incoming consent',async({page})=>{
 await openMember(page,'#friend=BBBB000000');
 await expect(page.locator('#openMemberFriends')).toBeVisible();
 await expect(page.locator('#memberFriendsModal')).toBeHidden();
 await expect(page.locator('#memberReferralModal')).toBeHidden();
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
 await expect(page.getByRole('button',{name:'邀請優惠',exact:true})).toHaveCount(0);
 await page.locator('#openMemberFriends').click();
 await expect(page.locator('#memberFriendsModal')).toBeVisible();
 await expect(page.locator('#friendLookupCode')).toHaveValue('');
 await expect(page.locator('#memberFriendsModal')).toContainText('好友關係成立後，符合資格的邀請人會自動收到好友券，不必另外領取。');
 await page.locator('[data-operation=accept]').click();
 await expect(page.locator('#memberFriendList')).toContainText('已加好友');
 await expect(page.locator('[data-operation=accept]')).toHaveCount(0);
 const calls=await page.evaluate(()=>p2Calls.map(c=>c.action));
 expect(calls).toEqual(['member.friend.list','member.friend.accept','member.friend.list']);
 await page.keyboard.press('Escape');
 await expect(page.locator('#memberFriendsModal')).toBeHidden();
 await expect(page.locator('#openMemberFriends')).toBeFocused();
});

test('self-blocked friendship can be unblocked without adding it back',async({page})=>{
 await openMember(page);
 await page.locator('#openMemberFriends').click();
 await page.getByRole('button',{name:'封鎖',exact:true}).click();
 await expect(page.locator('#memberFriendList')).toContainText('已封鎖');
 await expect(page.locator('#memberFriendList button')).toHaveCount(1);
 await page.getByRole('button',{name:'解除封鎖',exact:true}).click();
 await expect(page.locator('#memberFriendList li')).toHaveCount(0);
 const mutations=await page.evaluate(()=>p2Calls.filter(c=>!c.action.endsWith('.list')));
 expect(mutations).toEqual([
   {action:'member.friend.block',payload:{memberCode:'BBBB'}},
   {action:'member.friend.remove',payload:{memberCode:'BBBB'}},
 ]);
});

test('reward link pre-fills and waits for explicit confirmation',async({page})=>{
 await openMember(page,'#reward=CCCC');
 await expect(page.locator('#memberReferralModal')).toBeVisible();
 await expect(page.locator('#memberReferralInviteCode')).toHaveValue('CCCC');
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
 await page.locator('#bindMemberReferral').click();
 await expect(page.locator('#memberReferralStatus')).toContainText('邀請成功！你已獲得 1 張好友優惠票券');
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(1);
 expect((await page.evaluate(()=>p2Calls))[0]).toMatchObject({action:'member.referral.bind',payload:{memberCode:'CCCC'}});
});

test('reward input rejects foreign URLs and self referral without a write',async({page})=>{
 await openMember(page,'#reward=CCCC');
 await expect(page.locator('#memberReferralModal')).toBeVisible();
 await page.locator('#memberReferralInviteCode').fill('https://foreign.test/member/#reward=CCCC');
 await page.locator('#bindMemberReferral').click();
 await expect(page.locator('#memberReferralStatus')).toContainText('不是本站連結');
 await page.locator('#memberReferralInviteCode').fill('AAAA');
 await page.locator('#bindMemberReferral').click();
 await expect(page.locator('#memberReferralStatus')).toContainText('不可使用自己的');
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});

for(const [width,theme] of [[320,'light'],[390,'dark']])test('reward dialog fits '+width+' '+theme+' and retains keyboard focus',async({page},info)=>{
 await page.setViewportSize({width,height:844});await page.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=theme),theme);
 await openMember(page,'#reward=CCCC');await expect(page.locator('#memberReferralForm')).toBeVisible();
 const dialog=page.locator('#memberReferralModal .member-referral-dialog'), bounds=await dialog.boundingBox();
 expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);
 expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
 await info.attach('reward-mobile',{body:await page.screenshot(),contentType:'image/png'});
 await page.locator('#closeMemberReferral').focus();await page.keyboard.press('Shift+Tab');
 expect(await page.evaluate(()=>document.getElementById('memberReferralModal').contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(page.locator('#memberReferralModal')).toBeHidden();await expect(page.locator('#openMemberFriends')).toBeFocused();
});

test('selected-scope member QA verifies separate friend controls and manual referral without writes',async({page})=>{
 await openMember(page);await page.evaluate(()=>history.replaceState(null,'','/MemberWebsocket-dev/member/'));
 await page.evaluate(fs.readFileSync(path.join(root,'user-test-control.js'),'utf8').replace('  window.MemberUserTestControl =','  window.qaNodes={memberQrControlsCase,memberFriendControlsCase};\n  window.MemberUserTestControl ='));
 for (const node of ['memberQrControlsCase','memberFriendControlsCase']) {
  const result=await page.evaluate(node=>qaNodes[node](),node);
  expect(result.status,JSON.stringify(result)).toBe('passed');
 }
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});

for(const [width,theme] of [[320,'light'],[390,'dark'],[1280,'light']])test('member code and friend shortcuts stay usable at '+width+' '+theme,async({page},info)=>{
 await page.setViewportSize({width,height:844});await page.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=theme),theme);
 await openMember(page);
 const group=page.locator('#memberPassActions'), buttons=group.locator('button.member-referral-trigger');
 await expect(buttons).toHaveCount(2);
 expect(await buttons.evaluateAll(nodes=>nodes.map(node=>node.id))).toEqual(['copyMemberIdentityCode','openMemberFriends']);
 expect(await group.evaluate(node=>{
   const area=node.closest('#memberPass').getBoundingClientRect();
   return Array.from(node.querySelectorAll('button')).every(button=>{
     const r=button.getBoundingClientRect();
     return r.width>=70&&r.height>=44&&r.left>=area.left-1&&r.right<=area.right+1;
   })&&document.documentElement.scrollWidth<=innerWidth+1;
 })).toBe(true);
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.copiedPassMember=text}}));
 await page.locator('#copyMemberIdentityCode').click();await expect(page.locator('#memberCodeCopyStatus')).toContainText('會員編號已複製');
 expect(await page.evaluate(()=>window.copiedPassMember)).toBe('AAAA');
 await page.locator('#openMemberFriends').click();await expect(page.locator('#memberFriendsModal')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.locator('#memberFriendsModal')).toBeHidden();
 expect(await page.evaluate(()=>p2Calls.map(c=>c.action))).toEqual(['member.friend.list']);
 await info.attach('member-pass-actions-'+width+'-'+theme,{body:await page.locator('#memberPass').screenshot(),contentType:'image/png'});
});

test('member onboarding spotlight reposition emits no blocked inline-style CSP violations', async ({ page }) => {
  const errors = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    window.__tourCspViolations = [];
    document.addEventListener('securitypolicyviolation', event => {
      window.__tourCspViolations.push({
        directive: event.effectiveDirective,
        blockedURI: event.blockedURI,
      });
    });
  });
  page.on('console', entry => {
    if (entry.type() === 'error' && /Applying inline style|violates the following Content Security Policy/.test(entry.text())) {
      errors.push(entry.text());
    }
  });
  await page.goto(base + '/event/');
  await expect(page.locator('#eventList .event-ticket button')).toBeVisible();
  await expect(page.locator('#memberTourDialog')).toBeHidden();
  await page.locator('#openMemberTour').evaluate(button => button.click());
  await expect(page.locator('#memberTourDialog')).toBeVisible();
  const masks = page.locator('[data-member-tour-mask]');
  await expect(masks).toHaveCount(4);
  await page.locator('#memberPractice .member-practice-actions button').last().click();
  await expect(page.locator('#memberTourDialog')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(180);
  expect(await page.evaluate(() => window.__tourCspViolations.filter(v => v.directive.startsWith('style-src')))).toEqual([]);
  expect(errors.filter(message => /inline style/.test(message))).toEqual([]);
  const states = await masks.evaluateAll(nodes => nodes.map(node => ({
    region: node.dataset.memberTourMask,
    display: getComputedStyle(node).display,
    position: getComputedStyle(node).position,
  })));
  expect(states.every(mask => mask.position === 'absolute')).toBe(true);
});

for (const surface of ['member','points','event','calendar','booking']) for (const [theme, width] of [['light',390],['dark',390],['light',320],['dark',320]]) {
  test('compact monthly tier offers appear in '+surface+' '+theme+' '+width+' only when opened, with one mobile tier panel',async({page},info)=>{
    await page.setViewportSize({width,height:844});
    await page.goto(base+'/'+surface+'/');
    await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
    await expect(page.locator('#'+surface+'View')).toBeVisible();
    await page.addScriptTag({url:base+'/member/monthly-tier-benefits.js'});
    await page.evaluate(surface=>{
      const tiers=[
        {key:'general',requiredServiceMinutes:0,label:'一般會員',styleKey:'forest',offers:[{kind:'ticket',title:'一般級券',startsOn:'2026-11-01',endsOn:'2026-11-30'}]},
        {key:'silver',requiredServiceMinutes:600,label:'銀級會員',styleKey:'lavender',privileges:{maxOnlineBookingDays:30},offers:[{kind:'activity',title:'銀級活動',startsOn:'2026-11-15',endsOn:'2026-11-15'}]},
        {key:'gold',requiredServiceMinutes:1800,label:'金級會員',styleKey:'cherry',offers:[]},
        {key:'platinum',requiredServiceMinutes:3600,label:'白金會員',styleKey:'ocean',offers:[{kind:'ticket',title:'白金優惠',startsOn:'2026-11-03',endsOn:'2026-11-30'}]}
      ];
      window.__tierRequests=[];
      const config={supabaseUrl:location.origin,business:'QA'};
      if (surface==='booking') {
        window.BookingSystem.monthlyTierBenefits=async(_config,_token)=>{
          window.__tierRequests.push({surface});
          return {month:'2026-11',tiers};
        };
      } else {
        const originalRequest=window.MemberSystem.request;
        window.MemberSystem.request=(_config,_client,_token,action,...rest)=>{
          if(action!=='user.member.monthly-tier-benefits')return originalRequest(_config,_client,_token,action,...rest);
          window.__tierRequests.push({surface:_client,action});
          return Promise.resolve({month:'2026-11',tiers});
        };
      }
      return window.MemberMonthlyTierBenefits.bind(
        document.querySelector('[data-member-monthly-tier-widget]'),
        config,'qa-id-token',
        {lineUserId:'QA-A',tierKey:'silver',status:'active',profileComplete:true,membershipRequired:false,
          tierProgress:{currentRequiredServiceMinutes:600,nextTierKey:'gold',nextTierLabel:'金級會員',
            nextRequiredServiceMinutes:1800,serviceMinutesTotal:1710,remainingServiceMinutes:90}},
        surface
      );
    },surface);
    const widget=page.locator('[data-member-monthly-tier-widget]');
    await expect(widget).toBeVisible();
    expect(await widget.evaluate(node=>node.open)).toBe(false);
    expect(await widget.evaluate(node=>Math.round(node.getBoundingClientRect().height))).toBeLessThanOrEqual(66);
    expect(await page.evaluate(()=>window.__tierRequests.length)).toBe(0);
    const action=widget.locator('[data-member-monthly-tier-teaser]');
    await expect(action).toHaveText('展開查看');
    expect(await widget.locator('summary').evaluate(node=>getComputedStyle(node).cursor)).toBe('pointer');
    const collapsedHint=await action.evaluate(node=>({
      background:getComputedStyle(node).backgroundColor,
      color:getComputedStyle(node).color,
      border:getComputedStyle(node).borderStyle
    }));
    expect(collapsedHint.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(collapsedHint.border).toBe('solid');
    await widget.locator('summary').click();
    await expect(action).toHaveText('收合內容');
    await expect(widget.locator('[data-member-monthly-tier-tabs] button')).toHaveCount(4);
    await expect(widget.locator('[data-member-monthly-tier-tabs] button.is-current')).toHaveCount(1);
    await expect(widget.locator('[data-member-monthly-tier-tabs] button.is-current')).toHaveAttribute('data-tier-key','silver');
    await expect(widget.locator('[data-member-monthly-tier-tabs] button.is-current')).toHaveAttribute('data-membership-tier-style','lavender');
    const cardStyleParity=await widget.evaluate(node=>{
      const pairs=[['general','forest'],['silver','lavender'],['gold','cherry'],['platinum','ocean']];
      return pairs.map(([tierKey,styleKey])=>{
        const tab=node.querySelector('[data-member-monthly-tier-tabs] button[data-tier-key="'+tierKey+'"]');
        const testCard=document.createElement('div');
        testCard.className='membership-progress';
        testCard.dataset.membershipTierStyle=styleKey;
        testCard.style.position='absolute';
        testCard.style.visibility='hidden';
        testCard.style.color='var(--membership-card-soft)';
        document.body.appendChild(testCard);
        const row={
          tierKey,styleKey,
          tabBackground:getComputedStyle(tab).backgroundColor,
          tabText:getComputedStyle(tab).color,
          cardBackground:getComputedStyle(testCard).backgroundColor,
          cardText:getComputedStyle(testCard).color,
        };
        testCard.remove();
        return row;
      });
    });
    for (const row of cardStyleParity) {
      expect(row.tabBackground).toBe(row.cardBackground,row.tierKey+' should match member card background');
      expect(row.tabText).toBe(row.cardText,row.tierKey+' should match member card label color');
    }
    await expect(widget.locator('[data-member-monthly-tier-tabs] button[aria-pressed="true"] .member-monthly-tab-count')).toHaveText('1');
    await expect(widget.locator('[data-member-monthly-tier-tabs] button.is-current')).toHaveAttribute('aria-label',/目前會員階級/);
    // AC-446-06: all five portals use the shared heading only for visible benefits.
    const title=widget.getByRole('heading',{level:5,name:'會員專屬禮遇',exact:true});
    await expect(title).toBeVisible();
    await expect(widget).not.toContainText('階級特權');
    await expect(widget.locator('.member-monthly-privilege-value')).toHaveText('30 天');
    await expect(widget.locator('.member-monthly-tab-threshold')).toHaveText(['門檻 0 分鐘','門檻 10 小時','門檻 30 小時','門檻 60 小時']);
    await expect(widget.locator('.member-monthly-tab-progress')).toHaveText('距 金級會員 還差 1 小時 30 分鐘');
    await expect(widget.locator('.member-monthly-tier-progress')).toHaveText('距 金級會員 還差 1 小時 30 分鐘');
    await expect(widget.locator('.member-monthly-privilege-explanation > summary')).toHaveAccessibleName('最遠線上預約：查看說明');
    expect(await title.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth)).toBe(true);
    const palette = await widget.evaluate(node=>{
      const rgb=str=>[...String(str).matchAll(/\d+(?:\.\d+)?/g)].slice(0,3).map(m=>Number(m[0]));
      const luminance=c=>rgb(c).map(n=>{const v=n/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;})
        .reduce((sum,val,i)=>sum+val*[.2126,.7152,.0722][i],0);
      const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
      const label=node.querySelector('.member-monthly-benefits-heading strong');
      const selected=node.querySelector('[data-member-monthly-tier-tabs] button[aria-pressed="true"]');
      const offer=node.querySelector('.member-monthly-offer-title');
      const panel=node.querySelector('.member-monthly-tier');
      const colors=(el)=>({foreground:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor});
      const a=colors(label),b=colors(selected),c=colors(offer),p=colors(panel);
      return {
        heading:contrast(a.foreground,getComputedStyle(node.querySelector('summary')).backgroundColor),
        tab:contrast(b.foreground,b.background),
        offer:contrast(c.foreground,p.background),
        benefits:contrast(getComputedStyle(node.querySelector('.member-monthly-privilege-title')).color,
          getComputedStyle(node.querySelector('.member-monthly-privilege-group')).backgroundColor),
        surface:getComputedStyle(node).backgroundColor,
        tabBackground:b.background
      };
    });
    expect(palette.heading).toBeGreaterThanOrEqual(4.5);
    expect(palette.tab).toBeGreaterThanOrEqual(4.5);
    expect(palette.offer).toBeGreaterThanOrEqual(4.5);
    expect(palette.benefits).toBeGreaterThanOrEqual(4.5);
    const surfaceRGB=Number(palette.surface.match(/\d+/)?.[0]||0);
    expect(theme==='dark'?surfaceRGB<100:surfaceRGB>200).toBe(true);
    await expect(widget.locator('[data-member-monthly-tier-overview] .member-monthly-tier')).toHaveCount(1);
    await expect(widget.locator('.member-monthly-tier.is-current')).toContainText('銀級會員');
    await expect(widget.locator('.member-monthly-tier.is-current')).toHaveAttribute('data-membership-tier-style','lavender');
    await expect(widget.locator('[data-member-monthly-tier-overview]')).toContainText('銀級活動');
    await expect(widget.locator('[data-member-monthly-tier-overview]')).not.toContainText('一般級券');
    await widget.locator('[data-member-monthly-tier-tabs] button').first().click();
    await expect(widget.locator('[data-member-monthly-tier-overview]')).toContainText('一般級券');
    await expect(widget.locator('.member-monthly-privilege-title')).toHaveCount(0);
    await widget.locator('[data-member-monthly-tier-tabs] button').last().click();
    await expect(widget.locator('[data-member-monthly-tier-overview]')).toContainText('白金優惠');
    await expect(widget.locator('[data-member-monthly-ticket-claim]')).toHaveCount(0);
    expect(await page.evaluate(()=>window.__tierRequests.length)).toBe(1,'switching tabs must not refetch');
    const overflowing=await widget.evaluate(node=>{
      const bounds=node.getBoundingClientRect();
      return bounds.left < -1 || bounds.right > innerWidth+1;
    });
    expect(overflowing).toBe(false);
    await widget.locator('summary').click();
    expect(await widget.evaluate(node=>node.open)).toBe(false);
    await expect(action).toHaveText('展開查看');
    // Actual page after the signed-in tier badge is populated: the action
    // and disclosure arrow must wrap as one pill, not leave a lonely arrow.
    const compactLayout=await widget.locator('summary').evaluate(node=>{
      const action=node.querySelector('[data-member-monthly-tier-teaser]');
      const outer=node.getBoundingClientRect(), inner=action.getBoundingClientRect();
      const arrow=getComputedStyle(action,'::after');
      return {standalone:getComputedStyle(node,'::after').display,
        arrow:arrow.content, arrowDisplay:arrow.display,
        contained:inner.left>=outer.left&&inner.right<=outer.right&&inner.bottom<=outer.bottom,
        height:Math.round(outer.height)};
    });
    expect(compactLayout.standalone).toBe('none');
    expect(compactLayout.arrow).toContain('⌄');
    expect(compactLayout.arrowDisplay).not.toBe('none');
    expect(compactLayout.contained).toBe(true);
    expect(compactLayout.height).toBeLessThanOrEqual(66);
    await info.attach('compact-monthly-tier-'+surface,{body:await widget.screenshot(),contentType:'image/png'});
    await widget.evaluate((root,surface)=>window.MemberMonthlyTierBenefits.bind(root,
      {supabaseUrl:location.origin,business:'QA',membershipTierEnabled:false},'qa-id-token',
      {lineUserId:'QA-A',tierKey:'silver',status:'active',profileComplete:true},surface),surface);
    await expect(widget).toBeHidden();
    expect(await page.evaluate(()=>window.__tierRequests.length)).toBe(1);
  });
}

test('former service recipient can read past appointment time and status on a narrow screen without proxy actions',async({page})=>{
 await page.setViewportSize({width:320,height:700});
 await openMember(page);
 const history=page.locator('#memberReceivedBookingHistory');
 const summary=history.getByText('過往受預約紀錄');
 await expect(summary).toBeVisible();
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
 await history.locator('summary').focus();
 await page.keyboard.press('Enter');
 await expect(history.getByRole('listitem')).toHaveText('2026-12-01　09:30　已完成');
 expect(await page.evaluate(()=>p2Calls)).toEqual([{action:'member.received-bookings.list',payload:{}}]);
 await expect(history.locator('button,a,input')).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('member-profile-ready',{detail:{profile:{lineUserId:'QA-B',profileComplete:true}}})));
 await expect(history).not.toHaveAttribute('open','');
 await expect(history.getByRole('listitem')).toHaveCount(0);
});

test('booking tour skips unavailable snapshot when merchant benefit grants disabled',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto(base+'/booking/?business=fixture-tour-no-benefits');await expect(page.locator('#bookingView')).toBeVisible();await expect(page.locator('#bookingAccessibleToggle')).toBeHidden();
 await page.locator('#openMemberTour').evaluate(b=>b.click());await expect(page.locator('#memberPractice')).toBeVisible();const visited=await advancePractice(page);expect(visited.has('booking-snapshot-open')).toBe(false);expect(visited.has('booking-result')).toBe(true);expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});
test('booking history and point disclosure practice do not open actual modals or histories',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto(base+'/booking/?business=fixture-tour-benefits');await expect(page.locator('#calendarGrid button')).toBeVisible();await page.locator('#openMemberTour').evaluate(b=>b.click());const booking=await advancePractice(page);expect(booking.has('booking-history')).toBe(true);await expect(page.locator('#bookingDayModal')).toBeHidden();expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
 await page.goto(base+'/points/');await expect(page.locator('#pointsView')).toBeVisible();const history=page.locator('#ticketHistoryDisclosure');await expect(history).not.toHaveAttribute('open','');await page.locator('#openMemberTour').evaluate(b=>b.click());const points=await advancePractice(page);expect(points.has('points-history')).toBe(true);await expect(history).not.toHaveAttribute('open','');expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});
for(const width of [320,390,1280])test('R2 booking practice requires selections and preserves untouched real draft '+width,async({page},info)=>{
 await page.setViewportSize({width,height:844});await page.goto(base+'/booking/?business=fixture-tour-benefits');await expect(page.locator('#calendarGrid button')).toBeVisible();await page.locator('#memberNote').evaluate(el=>el.value='unsubmitted draft');await page.locator('#openMemberTour').evaluate(b=>b.click());const panel=page.locator('#memberPractice');
 while(await panel.getAttribute('data-step')!=='booking-date'){for(const d of await panel.locator('details:not([open]) > summary').all())await d.click();await panel.locator('.member-practice-actions button').last().click();}
 await panel.locator('.member-practice-actions button').last().click();await expect(panel).toHaveAttribute('data-step','booking-date');await expect(panel.locator('[role=alert]')).toContainText('必要操作');
 await info.attach('required-practice-'+width,{body:await page.screenshot(),contentType:'image/png'});const visited=await advancePractice(page);expect(visited.has('inline-offers')).toBe(true);expect(visited.has('booking-benefits')).toBe(false);expect(visited.has('booking-review')).toBe(true);expect(visited.has('booking-result')).toBe(true);await expect(page.locator('#appointmentPanel')).toBeHidden();await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();expect(await page.locator('#memberNote').inputValue()).toBe('unsubmitted draft');expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});
test('R2 second point card selection changes practice only',async({page})=>{
 await page.goto(base+'/points/');await expect(page.locator('#pointsView')).toBeVisible();await page.locator('#openMemberTour').evaluate(b=>b.click());const panel=page.locator('#memberPractice');while(await panel.getAttribute('data-step')!=='points-tab'){for(const summary of await panel.locator('details:not([open]) > summary').all())await summary.click();await panel.locator('.member-practice-actions button').last().click();}
 await panel.getByRole('button',{name:'身體集點卡'}).click();await expect(panel.getByRole('button',{name:'身體集點卡'})).toHaveAttribute('aria-pressed','true');await panel.locator('.member-practice-actions button').last().click();await expect(panel).toHaveAttribute('data-step','points-progress');await page.locator('#memberTourDismiss').click();expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});
test('R2 keyboard can open practice explanation and Tab onward to the next control',async({page})=>{
 await page.goto(base+'/member/');await expect(page.locator('#memberView')).toBeVisible();await page.locator('#openMemberTour').evaluate(b=>b.click());
 const panel=page.locator('#memberPractice'),summary=panel.locator('summary');await expect(summary).toBeVisible();
 await summary.focus();await page.keyboard.press('Enter');await expect(panel.locator('details')).toHaveAttribute('open','');
 await page.keyboard.press('Tab');await expect(panel.locator('.member-practice-actions button:last-child')).toBeFocused();
 await page.keyboard.press('Enter');await expect(panel).not.toHaveAttribute('data-step','member-pass');
 expect(await page.evaluate(()=>p2Calls)).toHaveLength(0);
});

test('R3 original member read-only tutorial uses live disclosures and preserves real account draft',async({page})=>{
 await page.setViewportSize({width:390,height:844});await openMember(page);
 const widget=page.locator('[data-member-monthly-tier-widget]'),history=page.locator('#memberReceivedBookingHistory');
 await page.addScriptTag({url:base+'/member/native-readonly-tour.js'});
 await page.addScriptTag({url:base+'/member/monthly-tier-benefits.js'});
 await page.evaluate(()=>{const original=MemberSystem.request;MemberSystem.request=async(c,t,k,action,payload={})=>{if(action!=='user.member.monthly-tier-benefits')return original(c,t,k,action,payload);p2Calls.push({action,payload});return {month:'2026-12',tiers:[{key:'general',label:'一般會員',styleKey:'forest',offers:[]},{key:'silver',label:'銀級會員',styleKey:'lavender',offers:[]}]};};return MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{supabaseUrl:location.origin,business:'QA'},'fixture',{lineUserId:'QA-A',tierKey:'general',status:'active',profileComplete:true},'member');});
 await expect(widget.locator('summary')).toBeVisible();await expect(history.locator('summary')).toBeVisible();
 await page.evaluate(()=>{document.getElementById('allProfileSurname').value='未送出草稿';});
 const initial=await page.evaluate(()=>({tier:document.querySelector('[data-member-monthly-tier-widget]').open,history:document.getElementById('memberReceivedBookingHistory').open}));
 await page.locator('#openMemberTour').click();await expect(page.locator('#memberTourDialog')).toBeVisible();
 expect(await page.locator('#app').evaluate(el=>el.inert)).toBe(false);await expect(page.locator('#memberPractice')).toBeHidden();
 // Read-only display acknowledgements may use the shared Next button; native
 // controls themselves must be operated to progress their required steps.
 for(const title of ['會員卡','升等進度','個人資料']){
  await expect(page.locator('#memberTourTitle')).toContainText(title);await page.locator('#memberTourNext').click();
 }
 await expect(page.locator('#memberTourTitle')).toContainText('本月階級');
 await widget.locator('summary').click();await expect(widget).toHaveAttribute('open','');
 await expect(page.locator('#memberTourTitle')).toContainText('受預約紀錄');
 const silver=widget.locator('[data-member-monthly-tier-tabs] button[data-tier-key="silver"]');await silver.click();await expect(silver).toHaveAttribute('aria-pressed','true');
 expect(await page.evaluate(()=>document.getElementById('allProfileEditForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})))).toBe(false);
 await history.locator('summary').click();await expect(history).toHaveAttribute('open','');
 await expect(history.getByRole('listitem')).toHaveText('2026-12-01　09:30　已完成');
 await page.locator('#memberTourDismiss').click();await expect(page.locator('#memberTourDialog')).toBeHidden();
 expect(await page.evaluate(()=>({tier:document.querySelector('[data-member-monthly-tier-widget]').open,history:document.getElementById('memberReceivedBookingHistory').open}))).toEqual(initial);
 expect(await page.locator('#allProfileSurname').inputValue()).toBe('未送出草稿');
 await expect(widget.locator('[data-member-monthly-tier-tabs] button[data-tier-key="general"]')).toHaveAttribute('aria-pressed','true');
 expect(await page.evaluate(()=>p2Calls)).toEqual([{action:'user.member.monthly-tier-benefits',payload:{}},{action:'member.received-bookings.list',payload:{}}]);
});

test('AC-456 received bookings use the pending tone only for an explicit pending label',async({page})=>{
 await openMember(page,'?business=shop-fixture');
 const history=page.locator('#memberReceivedBookingHistory');
 // The recipient endpoint returns date, time and a localized label only.
 await page.evaluate(()=>{
  const request=window.MemberSystem.request;
  window.MemberSystem.request=async(...args)=>{
   const result=await request(...args);
   if(args[3]==='member.received-bookings.list')result.bookings=['待確認','已確認','已完成','已取消','未成立']
    .map((statusLabel,i)=>({bookingDate:'2026-12-01',startTime:'1'+i+':30',statusLabel}));
   return result;
  };
 });
 await history.locator('summary').click();
 const records=history.getByRole('listitem');
 await expect(records).toHaveCount(5);
 await expect(history.locator('[data-booking-tone]')).toHaveCount(1);
 const pending=records.first();
 await expect(pending).toHaveAttribute('data-booking-tone','pending');
 await expect(pending).toHaveText('2026-12-01　10:30　待確認');
 await expect(records.last()).toContainText('未成立');
 const labels=records.locator('.member-booking-status');
 await expect(labels).toHaveText(['待確認','已確認','已完成','已取消','未成立']);
 for(const [width,rootSize] of [[320,16],[360,16],[390,16],[768,16],[1280,16],[320,32]]){
  await page.setViewportSize({width,height:844});
  await page.evaluate(px=>document.documentElement.style.fontSize=px+'px',rootSize);
  for(const theme of ['light','dark']){
   await page.evaluate(mode=>{document.documentElement.dataset.theme=mode;},theme);
   const [background,ink,border]=theme==='dark'
    ? ['rgb(43, 38, 23)','rgb(229, 198, 117)','rgb(189, 156, 72)']
    : ['rgb(255, 244, 217)','rgb(118, 88, 23)','rgb(160, 121, 35)'];
   await expect(pending).toHaveCSS('background-color',background);
   await expect(pending).toHaveCSS('color',ink);
   await expect(pending).toHaveCSS('border-top-color',border);
   await expect(pending).toHaveCSS('border-top-style','solid');
   await require('./booking-tone.cjs').checkMemberStatus(labels,rootSize*17/16);
   expect(await pending.evaluate(el=>el.clientWidth>=el.scrollWidth&&el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  }
 }
 expect(await page.evaluate(()=>p2Calls)).toEqual([{action:'member.received-bookings.list',payload:{}}]);
});
