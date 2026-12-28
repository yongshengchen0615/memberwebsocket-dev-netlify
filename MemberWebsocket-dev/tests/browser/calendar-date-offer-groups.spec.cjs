const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const file = name => fs.readFileSync(path.join(root, 'calendar', name));
const available = {
  itemType: 'event', calendarItemId: 'public-ticket', title: '一般會員活動票券',
  startsOn: '2026-12-12', endsOn: '2026-12-12', tierEligible: true, locked: false,
  allowedTierLabels: ['一般會員'], linkLabel: '查看票券',
  linkUrl: 'https://older.example/event/?source=event-ticket-calendar&eventTicketId=EVT-A'
};
const locked = {
  itemType: 'event', calendarItemId: 'silver-event', title: '銀級專屬活動',
  startsOn: '2026-12-12', endsOn: '2026-12-12', tierEligible: false, locked: true,
  allowedTierLabels: ['銀級會員'], lockReason: '需符合銀級會員才可使用。',
  linkLabel: '參加活動', linkUrl: 'https://other.example/activity/'
};
const holiday = {
  itemType: 'holiday', calendarItemId: 'day-off', title: '技師休假',
  status: 'active', startsOn: '2026-12-12', endsOn: '2026-12-12'
};
const rankOffer = (name, tier, kind, isLocked) => ({
  itemType: 'event', calendarItemId: name, title: name,
  startsOn: '2026-12-12', endsOn: '2026-12-12',
  allowedTierKeys: [tier], allowedTierLabels: ['一般會員','銀級會員','金級會員','白金會員'],
  tierEligible: !isLocked, locked: isLocked,
  ...(kind === 'ticket' ? { eventTicketId: 'EVT-' + name } : {}),
  linkLabel: '查看', linkUrl: kind === 'ticket'
    ? 'https://old.example/event/?source=event-ticket-calendar&eventTicketId=EVT-2'
    : 'https://old.example/activity/'
});
const cases = {
  four: [
    rankOffer('可用一般活動','general','activity',false),
    rankOffer('鎖定銀級票券','silver','ticket',true),
    rankOffer('可用銀級票券','silver','ticket',false),
    rankOffer('鎖定白金活動','platinum','activity',true),
    rankOffer('可用白金活動','platinum','activity',false),
    rankOffer('鎖定白金票券','platinum','ticket',true),
    rankOffer('可用金級票券','gold','ticket',false),
    rankOffer('鎖定金級活動','gold','activity',true),
  ],
  mixed: [available, locked],
  locked: [locked],
  holiday: [available, locked, holiday],
  hidden: [],
  legacy: [
    {
      itemType:'event', calendarItemId:'OLD-ACTIVITY', title:'舊銀級活動',
      startsOn:'2026-12-12', endsOn:'2026-12-12',
      accent:'#e3e3e3', accentMode:'lowest_tier', tierStyleKey:'ocean',
      allowedTierKeys:['silver','gold','platinum'], allowedTierLabels:['銀級會員'],
      tierEligible:true, locked:false
    },
    {
      itemType:'event', calendarItemId:'OLD-TICKET', eventTicketId:'EVT-OLD',
      title:'舊金級票卷', startsOn:'2026-12-12', endsOn:'2026-12-12',
      accent:'#e3e3e3', accentMode:'lowest_tier', tierStyleKey:'gold',
      allowedTierKeys:['gold','platinum'], allowedTierLabels:['金級會員'],
      tierEligible:false, locked:true
    }
  ]
};
const ids = [
  'loadingView','loadingProgress','loadingProgressBar','loadingProgressText','loadingStatus',
  'errorView','errorTitle','errorMessage','joinMemberButton','retryButton','calendarView',
  'displayName','membershipProgress','previousMonthButton','nextMonthButton','todayButton',
  'monthTitle','calendarSummary','calendarRangeNotice','calendarGrid','calendarOngoingTickets',
  'calendarOngoingTicketList','emptyView','calendarDetailModal','closeCalendarDetailButton',
  'calendarDetailTitle','calendarDetailDate','calendarDetailItems'
];
const actualHtml = file('index.html').toString('utf8');
// Only the real page's local published styles and the two real controller files
// are served by the full-page visual fixture; other flows remain synthetic.
const actualAssets = new Set([...actualHtml.matchAll(/<link[^>]*href="([^"]+\.css)(?:\?[^"]*)?"/g)].map(([,href])=>new URL(href,'https://calendar-test.example/calendar/').pathname));
actualAssets.add('/theme.js');actualAssets.add('/calendar/app.js');actualAssets.add('/user-practice.js');actualAssets.add('/user-tour.js');actualAssets.add('/member/monthly-tier-benefits.js');
let server, base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/calendar-theme-fixture.js') {
      const selected=cases[url.searchParams.get('case')]||cases.mixed;
      const rows=selected.map(item=>({...item,description:'活動說明：長文字測試，限符合會員資格與指定預約條件後使用。'.repeat(2),usageConditionLabels:['需於活動期限內完成預約','僅符合本次服務項目時使用']}));
      res.setHeader('Content-Type','text/javascript');
      res.end('window.__fixtureItems='+JSON.stringify(rows)+';window.MemberSystem={bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=>"fixture",request:async()=>({profile:{displayName:"測試會員",lineUserId:"DEMO-CALENDAR",tierKey:"general"},items:window.__fixtureItems,ongoingTickets:[]}),subscribeRealtime(config,surface,refresh){window.__refreshCalendar=refresh;return ()=>{}}};window.MembershipProgress={render(){}};window.MemberMonthlyTierBenefits={bind(){}};window.BusinessContext={slug:"merchant-a"};');return;
    }
    if (actualAssets.has(url.pathname)&&url.pathname!=='/calendar/app.js') {
      const local=path.resolve(root,'.'+url.pathname);
      res.setHeader('Content-Type',url.pathname.endsWith('.css')?'text/css':'text/javascript');res.end(fs.readFileSync(local));return;
    }
    if (url.pathname==='/calendar/'&&url.searchParams.get('full')==='1') {
      const which=Object.hasOwn(cases,url.searchParams.get('case'))?url.searchParams.get('case'):'mixed';
      const html=actualHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('</body>','<script src="/theme.js"></script><script src="/calendar-theme-fixture.js?case='+which+'"></script><script src="/calendar/app.js"></script><script src="/user-practice.js"></script><script src="/user-tour.js"></script></body>');
      res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;
    }
    if (url.pathname === '/calendar/app.js' || url.pathname === '/calendar/styles.css'
        || url.pathname === '/calendar/mobile-type-badges.css') {
      res.setHeader('Content-Type', url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript');
      res.end(file(url.pathname.split('/').pop()));
      return;
    }
    if (url.pathname !== '/calendar/') { res.writeHead(404).end(); return; }
    const selected = cases[url.searchParams.get('case')] || cases.mixed;
    const fixture = JSON.stringify(selected).replace(/</g, '\\u003c');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><html lang="zh-Hant"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--theme-surface:#fff;--theme-surface-muted:#e6e8ea;--theme-disabled-text:#606870}</style><link rel="stylesheet" href="/calendar/styles.css"><link rel="stylesheet" href="/calendar/mobile-type-badges.css"></head><body><div id="app" class="app-shell">'
      + ids.filter(id => !['calendarView','calendarGrid','calendarDetailModal','closeCalendarDetailButton','calendarDetailTitle','calendarDetailDate','calendarDetailItems'].includes(id))
          .map(id => '<div id="' + id + '"></div>').join('')
      + '<main id="calendarView"><section id="calendarGrid" class="calendar-grid"></section></main>'
      + '<div id="calendarDetailModal" class="calendar-detail-modal hidden" role="dialog"><div class="calendar-detail-card">'
      + '<button id="closeCalendarDetailButton">×</button><h2 id="calendarDetailTitle"></h2>'
      + '<p id="calendarDetailDate"></p><div id="calendarDetailItems"></div></div></div>'
      + '</div><script>window.__fixtureItems=' + fixture + ';'
      + 'window.MemberSystem={bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=>"fixture",request:async()=>({profile:{displayName:"測試會員",lineUserId:"DEMO-CALENDAR",tierKey:"general"},items:window.__fixtureItems,ongoingTickets:[]}),subscribeRealtime(){return ()=>{}}};'
      + 'window.MembershipProgress={render(){}};window.MemberMonthlyTierBenefits={bind(){}};window.BusinessContext={slug:"merchant-a"};'
      + 'document.getElementById("calendarView").classList.add("hidden");document.getElementById("calendarDetailModal").classList.add("hidden");'
      + '</script><script src="/calendar/app.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

const secureOrigin = 'https://calendar-test.example';

async function open(page, which, full = false) {
  await page.clock.setFixedTime(new Date('2026-12-12T04:00:00Z'));
  // Keep the production HTTPS-only link policy intact while serving isolated
  // local fixtures. No external site or member data is contacted.
  await page.route(secureOrigin + '/**', async route => {
    const url = new URL(route.request().url());
    const response = await page.request.get(base + url.pathname + url.search);
    await route.fulfill({
      status: response.status(),
      body: await response.body(),
      headers: { 'content-type': response.headers()['content-type'] || 'text/plain' }
    });
  });
  await page.goto(secureOrigin + '/calendar/?case=' + which+(full?'&full=1':''));
  await expect(page.locator('#calendarView')).toBeVisible();
  if (which !== 'hidden' && which !== 'holiday') {
    await page.locator('[data-calendar-date="2026-12-12"]').click();
    await expect(page.locator('#calendarDetailModal')).toBeVisible();
  }
}

for (const width of [320, 390, 1280]) {
  test('calendar date shows usable and locked offer groups without horizontal clipping at '+width+'px', async ({ page }, info) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({width, height: 800});
    await open(page, 'mixed');
    const modal = page.locator('#calendarDetailModal');
    await expect(modal.locator('.calendar-detail-group.available.tickets')).toContainText('當日可用的票卷');
    await expect(modal.locator('.calendar-detail-group.locked.activities')).toContainText('未解鎖的會員活動');
    await expect(modal.locator('.calendar-detail-group.available .calendar-detail-item')).toHaveCount(1);
    await expect(modal.locator('.calendar-detail-group.locked .calendar-detail-item')).toHaveCount(1);
    await expect(modal.locator('.calendar-detail-group.locked')).toContainText('需符合銀級會員');
    await expect(modal.locator('.calendar-detail-group.locked a')).toHaveCount(0);
    const link = modal.locator('.calendar-detail-group.available a');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', /eventTicketId=EVT-A.*business=merchant-a/);
    await expect(modal.locator('.calendar-detail-type').first()).toHaveText('票卷');
    const overflow = await modal.locator('.calendar-detail-card').evaluate(el => ({
      card: el.scrollWidth > el.clientWidth + 1,
      page: document.documentElement.scrollWidth > window.innerWidth + 1
    }));
    expect(overflow).toEqual({card:false,page:false});
    await page.screenshot({path:info.outputPath('calendar-date-'+width+'.png')});
    expect(errors).toEqual([]);
  });
}

for (const width of [320, 390, 1280]) {
  test('holiday stays grey, non-interactive and never exposes same-day offers at ' + width + 'px', async ({page}, info) => {
    await page.setViewportSize({ width, height:800 });
    await open(page, 'holiday');
    const holidayDay = page.locator('#calendarGrid .calendar-day.is-holiday');
    await expect(holidayDay).toHaveCount(1);
    await expect(holidayDay).toHaveText('12');
    await expect(holidayDay).toHaveAttribute('aria-label', /休假日/);
    await expect(page.locator('#calendarGrid [data-calendar-date="2026-12-12"]')).toHaveCount(0);
    await expect(page.locator('#calendarGrid .calendar-item')).toHaveCount(0);
    await expect(page.locator('.calendar-detail-group.notice')).toHaveCount(0);
    await expect(page.locator('#calendarDetailModal')).toBeHidden();
    const rendered = await holidayDay.evaluate(el => ({
      tag: el.tagName,
      cursor: getComputedStyle(el).cursor,
      background: getComputedStyle(el).backgroundColor,
      normalBackground: getComputedStyle(document.querySelector('#calendarGrid .calendar-day:not(.is-holiday)')).backgroundColor,
      dayNumberBackground: getComputedStyle(el.querySelector('.day-number')).backgroundColor
    }));
    expect(rendered.tag).toBe('ARTICLE');
    expect(rendered.cursor).toBe('default');
    expect(rendered.background).not.toBe(rendered.normalBackground);
    expect(rendered.dayNumberBackground).toBe('rgba(0, 0, 0, 0)');
    await page.screenshot({path:info.outputPath('holiday-grey-'+width+'.png')});
  });
}

test('locked-only dates are visible and hidden items are not invented by the client', async ({page}) => {
  await open(page, 'locked');
  await expect(page.locator('.calendar-detail-group.locked')).toHaveCount(1);
  await expect(page.locator('.calendar-detail-group.available')).toHaveCount(0);
  await page.goto(secureOrigin+'/calendar/?case=hidden');
  await expect(page.locator('#calendarView')).toBeVisible();
  await expect(page.locator('[data-calendar-date]')).toHaveCount(0);
});

for (const width of [320, 390, 1280]) {
  test('four date offer categories retain tier-descending order at ' + width + 'px', async ({page}, info) => {
    await page.setViewportSize({width, height:800});
    await open(page, 'four');
    const modal = page.locator('#calendarDetailModal');
    await expect(modal.locator('.calendar-detail-group-header h3')).toHaveText([
      '當日可用的會員活動','當日可用的票卷',
      '未解鎖的會員活動','未解鎖的票卷'
    ]);
    await expect(modal.locator('.available.activities h4')).toHaveText(['可用白金活動','可用一般活動']);
    await expect(modal.locator('.available.tickets h4')).toHaveText(['可用金級票券','可用銀級票券']);
    await expect(modal.locator('.locked.activities h4')).toHaveText(['🔒 鎖定白金活動','🔒 鎖定金級活動']);
    await expect(modal.locator('.locked.tickets h4')).toHaveText(['🔒 鎖定白金票券','🔒 鎖定銀級票券']);
    await expect(modal.locator('.calendar-detail-group.locked a')).toHaveCount(0);
    const overflow = await modal.locator('.calendar-detail-card').evaluate(el => ({
      card: el.scrollWidth > el.clientWidth + 1,
      page: document.documentElement.scrollWidth > innerWidth + 1
    }));
    expect(overflow).toEqual({card:false,page:false});
    await page.screenshot({path:info.outputPath('calendar-four-tiers-' + width + '.png')});
  });
}

for (const width of [390, 1280]) {
  test('AC-015: old custom-colour activity and ticket use full lowest-tier palette on date and detail at '+width+'px', async ({page}) => {
    await page.setViewportSize({width,height:800});
    await open(page, 'legacy');
    const items = page.locator('[data-calendar-date="2026-12-12"] .calendar-item.is-tier-style');
    const details = page.locator('#calendarDetailModal .calendar-detail-item.is-tier-style');
    await expect(items).toHaveCount(2);
    await expect(details).toHaveCount(2);
    for (const [style,expectedBackground,expectedBadge] of [
      ['ocean','rgb(13, 59, 76)','rgb(61, 196, 197)'],
      ['gold','rgb(69, 50, 14)','rgb(230, 184, 79)']
    ]) {
      const day = items.filter({has:page.locator('span')}).filter({hasText:style==='ocean'?'舊銀級活動':'舊金級票卷'});
      await expect(day).toHaveAttribute('data-tier-card-style',style);
      const detail = details.filter({hasText:style==='ocean'?'舊銀級活動':'舊金級票卷'});
      await expect(detail).toHaveAttribute('data-tier-card-style',style);
      const colors = await detail.evaluate(el=>({
        card:getComputedStyle(el).backgroundColor,
        title:getComputedStyle(el.querySelector('h4')).color,
        badge:getComputedStyle(el.querySelector('.calendar-detail-type')).backgroundColor
      }));
      expect(colors).toEqual({card:expectedBackground,title:'rgb(253, 247, 237)',badge:expectedBadge});
      const marker = await day.evaluate(el=>({
        desktop:getComputedStyle(el).backgroundColor,
        mobile:getComputedStyle(el,'::before').backgroundColor
      }));
      expect(width<=430 ? marker.mobile : marker.desktop).toBe(expectedBackground);
    }
  });
}

// UI-456 complete published page, actual calendar renderer, populated offers and
// both themes. The older minimal behavior fixture and all assertions stay intact.
for(const {width,height,theme} of [
 {width:320,height:800,theme:'light'},{width:320,height:800,theme:'dark'},
 {width:844,height:390,theme:'light'},{width:844,height:390,theme:'dark'},
 {width:1280,height:800,theme:'light'},{width:1280,height:800,theme:'dark'},
]) test(`UI-456 populated activity calendar ${width}x${height} ${theme}`,async({page},info)=>{
  await page.setViewportSize({width,height});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
  await page.route('https://**',route=>route.abort());
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await open(page,'four',true);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  const modal=page.locator('#calendarDetailModal');
  await expect(modal.locator('.calendar-detail-group')).toHaveCount(4);
  await expect(modal.locator('.calendar-detail-item')).toHaveCount(8);
  await expect(modal.locator('.calendar-detail-group.locked a')).toHaveCount(0);
  const result=await modal.locator('.calendar-detail-card').evaluate(card=>{
    const parse=s=>{const vals=s.match(/[\d.]+/g).map(Number);return s.startsWith('color(srgb')?vals.slice(0,3).map(v=>255*v).concat(vals[3]??1):vals.slice(0,3).concat(vals[3]??1);};
    const lum=c=>c.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const over=(f,b)=>f.slice(0,3).map((v,i)=>v*f[3]+b[i]*(1-f[3])).concat(1);
    const results=[...card.querySelectorAll('.calendar-detail-date,.calendar-detail-group-header h3,.calendar-detail-group-count,.calendar-detail-item h4,.calendar-detail-item p,.calendar-detail-usage-conditions strong,.calendar-detail-usage-conditions li,.calendar-detail-link')].filter(el=>!el.hidden&&el.getClientRects().length).map(el=>{
      let current=el,bg=[];while(current){bg.unshift(parse(getComputedStyle(current).backgroundColor));current=current.parentElement;}
      const background=bg.reduce((base,layer)=>over(layer,base),[255,255,255,1]);const fg=over(parse(getComputedStyle(el).color),background);const a=lum(fg),b=lum(background);
      return {label:el.textContent.slice(0,35),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
    const bounds=card.getBoundingClientRect();return {results,cardOverflow:card.scrollWidth-card.clientWidth,pageOverflow:document.documentElement.scrollWidth-innerWidth,bounds:[bounds.left,bounds.right,bounds.top,bounds.bottom]};
  });
  expect(result.results.length).toBeGreaterThan(24);
  for(const r of result.results)expect(r.ratio,`${theme} ${width} ${r.label}`).toBeGreaterThanOrEqual(4.5);
  expect(result.cardOverflow).toBeLessThanOrEqual(1);expect(result.pageOverflow).toBeLessThanOrEqual(1);
  expect(result.bounds[0]).toBeGreaterThanOrEqual(-1);expect(result.bounds[1]).toBeLessThanOrEqual(width+1);
  expect(result.bounds[2]).toBeGreaterThanOrEqual(-1);expect(result.bounds[3]).toBeLessThanOrEqual(height+1);
  const close=modal.locator('#closeCalendarDetailButton');await close.focus();await expect(close).toBeInViewport();
  await info.attach(`calendar-full-${width}-${theme}`,{body:await page.screenshot(),contentType:'image/png'});
  await close.click();await expect(modal).toBeHidden();expect(errors).toEqual([]);
});


for (const width of [320,390,1280]) test('R3 calendar teaching operates original month controls and original date modal, restores month and never navigates at '+width+'px', async ({ page }) => {
  await page.setViewportSize({width,height:844});
  await open(page,'mixed',true);
  await page.locator('#closeCalendarDetailButton').click();
  const month=page.locator('#monthTitle'), start=await month.textContent();
  await page.locator('#previousMonthButton').click();
  const draft=await month.textContent();
  expect(draft).not.toBe(start);
  await expect(page.locator('#memberTourDialog')).toHaveAttribute('data-storage-key', /user-tour:calendar:/);
  await page.locator('#openMemberTour').click();
  await expect(page.locator('#memberTourDialog')).toBeVisible();
  expect(await page.locator('#app').evaluate(el=>el.inert)).toBe(false);
  await expect(page.locator('#memberPractice')).toBeHidden();
  await page.locator('#nextMonthButton').click();
  await expect(month).toHaveText(start);
  await page.locator('#previousMonthButton').click();
  await expect(month).toHaveText(draft);
  await page.locator('#todayButton').click();
  await expect(month).toHaveText(start);
  await page.locator('[data-calendar-date="2026-12-12"]').click();
  await expect(page.locator('#calendarDetailModal')).toBeVisible();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
  const originalUrl=page.url();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => {
    window.__opened = [];
    window.liff = {openWindow: options => window.__opened.push(options)};
  });
  await page.locator('#calendarDetailItems a').first().click();
  expect(page.url()).toBe(originalUrl);
  expect(await page.evaluate(() => window.__opened)).toEqual([]);
  await expect(page.locator('#memberTourDescription')).toContainText('不會開啟其他頁面');
  await page.locator('#closeCalendarDetailButton').click();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toHaveCount(0);
  await expect(page.locator('#memberTourDialog')).toBeVisible();
  await page.locator('#memberTourNext').click();
  await expect(page.locator('#memberTourDialog')).toBeHidden();
  await expect(month).toHaveText(draft);
  await page.locator('#nextMonthButton').click();
  await expect(month).toHaveText(start);
  await page.locator('[data-calendar-date="2026-12-12"]').click();
  const link = page.locator('#calendarDetailItems a').first();
  const url = await link.getAttribute('href');
  await link.click();
  expect(await page.evaluate(() => window.__opened)).toEqual([{url, external: false}]);
  expect(errors).toEqual([]);
});

async function startDatePractice(page, fixture) {
  await page.setViewportSize({width:390, height:844});
  await open(page, fixture, true);
  if (fixture === 'mixed') await page.locator('#closeCalendarDetailButton').click();
  await page.locator('#previousMonthButton').click();
  const originalMonth = await page.locator('#monthTitle').textContent();
  await page.locator('#openMemberTour').click();
  await expect(page.locator('#memberTourDialog')).toBeVisible();
  await page.locator('#nextMonthButton').click();
  await page.locator('#previousMonthButton').click();
  await page.locator('#todayButton').click();
  return originalMonth;
}

async function swipeCalendar(page, deltaX) {
  await page.locator('#calendarGrid').evaluate((grid, delta) => {
    const touch = clientX => new Touch({identifier:1, target:grid, clientX, clientY:200});
    grid.dispatchEvent(new TouchEvent('touchstart', {touches:[touch(175)], bubbles:true}));
    grid.dispatchEvent(new TouchEvent('touchend', {changedTouches:[touch(175 + delta)], bubbles:true}));
  }, deltaX);
}

test('R3 calendar: swiping during the date step cannot strand the user in a different month', async ({page}) => {
  const original = await startDatePractice(page, 'mixed');
  const title = page.locator('#monthTitle');
  const current = await title.textContent();
  expect(current).not.toBe(original);
  for (const delta of [-100,100]) {
    await swipeCalendar(page, delta);
    expect(await title.textContent()).toBe(current);
  }
  await page.locator('[data-calendar-date="2026-12-12"]').click();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#calendarDetailModal')).toBeHidden();
  await expect(page.locator('#memberTourDialog')).toBeHidden();
  await expect(page.locator('#openMemberTour')).toBeFocused();
  await expect(title).toHaveText(original);
  await swipeCalendar(page, -100);
  await expect(title).toHaveText(current);
});

for (const fixture of ['hidden', 'holiday']) {
  test('R3 calendar: unavailable dates never count as completed practice for ' + fixture, async ({page}) => {
    const original = await startDatePractice(page, fixture);
    await expect(page.locator('#calendarGrid [data-calendar-date]')).toHaveCount(0);
    expect(await page.locator('#memberTourTitle').textContent()).not.toContain('完成');
    await expect(page.locator('#memberTourDescription')).toContainText('沒有可開啟');
    await expect(page.locator('#memberTourProgress')).toHaveText('使用教學 4 / 6');
    await expect(page.locator('#memberTourNext')).toBeHidden();
    await page.locator('#memberTourDismiss').click();
    await expect(page.locator('#memberTourDialog')).toBeHidden();
    await expect(page.locator('#monthTitle')).toHaveText(original);
  });
}

test('R3 calendar: live changes during practice remove and restore available dates, and revoke access', async ({page}) => {
  await startDatePractice(page, 'mixed');
  await refreshPracticeItems(page, [holiday]);
  expect(await page.locator('#memberTourDescription').textContent()).toContain('沒有可開啟');
  await expect(page.locator('#memberTourNext')).toBeHidden();
  await refreshPracticeItems(page, [available]);
  await expect(page.locator('#memberTourDescription')).not.toContainText('沒有可開啟');
  await page.locator('[data-calendar-date="2026-12-12"]').click();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
  await page.evaluate(() => {
    window.BusinessContext.allows = () => false;
    window.dispatchEvent(new CustomEvent('business:features-changed'));
  });
  await expect(page.locator('#memberTourDialog')).toBeHidden();
  await expectPracticeDetailCleared(page);
});

async function refreshPracticeItems(page, rows) {
  await page.evaluate(items => {
    window.__fixtureItems = items;
    return window.__refreshCalendar();
  }, rows);
}

async function expectPracticeDetailCleared(page) {
  await expect(page.locator('#calendarDetailModal')).toBeHidden();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toHaveCount(0);
  await expect(page.locator('#calendarDetailItems')).toBeEmpty();
  await expect(page.locator('#calendarDetailDate')).toBeEmpty();
  await expect(page.locator('#calendarDetailTitle')).toHaveText('日期說明');
}

test('R3 calendar AC-001: an open teaching detail follows the current offers until the member closes it', async ({page}) => {
  const original = await startDatePractice(page, 'mixed');
  const day = page.locator('[data-calendar-date="2026-12-12"]');
  await day.click();
  const items = page.locator('#calendarDetailItems');
  await expect(items.locator('a')).toHaveCount(1);
  await refreshPracticeItems(page, [{ ...locked, title: '更新後的限定活動' }]);
  await expect(items).toContainText('更新後的限定活動');
  await expect(items).not.toContainText(available.title);
  await expect(items.locator('a')).toHaveCount(0);
  await expect(page.locator('#calendarDetailDate')).toHaveText('0 項可用 · 1 項未解鎖');
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
  await expect(page.locator('#memberTourProgress')).toHaveText('使用教學 5 / 6');
  await expect(page.locator('#memberTourNext')).toBeHidden();
  await page.locator('#closeCalendarDetailButton').click();
  await expect(day).toBeFocused();
  await expect(page.locator('#memberTourTitle')).toHaveText('教學完成');
  await page.locator('#memberTourNext').click();
  await expect(page.locator('#monthTitle')).toHaveText(original);
});

for (const change of ['withdrawn', 'holiday']) {
  test('R3 calendar AC-002: ' + change + ' date returns to selection without completing the open teaching detail', async ({page}) => {
    await startDatePractice(page, 'mixed');
    await page.locator('[data-calendar-date="2026-12-12"]').click();
    await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
    const other = { ...available, startsOn: '2026-12-13', endsOn: '2026-12-13' };
    await refreshPracticeItems(page, change === 'holiday' ? [available, holiday] : [other]);
    await expectPracticeDetailCleared(page);
    await expect(page.locator('#memberTourDialog')).toBeVisible();
    await expect(page.locator('#memberTourProgress')).toHaveText('使用教學 4 / 6');
    await expect(page.locator('#memberTourNext')).toBeHidden();
    await expect(page.locator('[data-calendar-date="2026-12-12"]')).toHaveCount(0);
    if (change === 'holiday') {
      await expect(page.locator('#memberTourDescription')).toContainText('沒有可開啟');
      await refreshPracticeItems(page, [other]);
    }
    await expect(page.locator('#memberTourTitle')).toHaveText('查看日期內容');
    await page.locator('[data-calendar-date="2026-12-13"]').click();
    await expect(page.locator('#memberTourProgress')).toHaveText('使用教學 5 / 6');
    await page.locator('#closeCalendarDetailButton').click();
    await expect(page.locator('#memberTourTitle')).toHaveText('教學完成');
  });
}

test('R3 calendar: refreshing under a different member exits the original detail and practice', async ({page}) => {
  await startDatePractice(page, 'mixed');
  await page.locator('[data-calendar-date="2026-12-12"]').click();
  await expect(page.locator('#calendarDetailModal #memberTourDialog')).toBeVisible();
  await page.evaluate(() => {
    const bootstrap = window.MemberSystem.request;
    window.MemberSystem.request = async (...args) => ({
      ...await bootstrap(...args), profile:{displayName:'另一會員',lineUserId:'DEMO-OTHER'}, items:[]
    });
    return window.__refreshCalendar();
  });
  await expect(page.locator('#displayName')).toHaveText('另一會員');
  await expect(page.locator('#memberTourDialog')).toBeHidden();
  await expect(page.locator('#calendarGrid [data-calendar-date]')).toHaveCount(0);
  await expectPracticeDetailCleared(page);
});

// The calendar owns its guide separately from the common page guide. Exercise
// the actual shared privilege widget inside the shipped calendar DOM.
for(const width of [320,390,1280]) test('R3 calendar AC961-CAL-TIER: original monthly benefit controls are taught and restored before month practice at '+width+'px',async({page})=>{
  await page.setViewportSize({width,height:844});
  await open(page,'mixed',true);
  await page.locator('#closeCalendarDetailButton').click();
  await page.addScriptTag({url:secureOrigin+'/member/monthly-tier-benefits.js'});
  await page.evaluate(()=>{
    const request=MemberSystem.request;
    window.__tierReads=0;
    MemberSystem.request=async(...args)=>{
      if(args[3]==='user.member.monthly-tier-benefits'){
        window.__tierReads++;
        return {month:'2026-12',tiers:[{key:'general',label:'一般會員',offers:[]},{key:'silver',label:'銀級',offers:[]}]};
      }
      return request(...args);
    };
    MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{supabaseUrl:'https://fixture.test',business:'merchant-a'},'fixture',{lineUserId:'DEMO-CALENDAR',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'calendar');
  });
  const widget=page.locator('[data-member-monthly-tier-widget]');
  const summary=widget.locator(':scope > summary'),silver=widget.locator('button[data-tier-key="silver"]'),general=widget.locator('button[data-tier-key="general"]');
  await summary.click();await silver.click();await expect(silver).toHaveAttribute('aria-pressed','true');await summary.click();
  await page.locator('#openMemberTour').click();
  await expect(page.locator('#memberTourTitle')).toContainText('本月階級優惠');
  await expect(page.locator('#memberTourNext')).toBeHidden();
  await summary.click();await expect(widget).toHaveJSProperty('open',true);
  await general.click();await expect(general).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#memberPractice')).toBeHidden();
  await page.locator('#memberTourNext').click();
  await expect(page.locator('#memberTourTitle')).toContainText('切換到下個月');
  await page.locator('#memberTourDismiss').click();
  await expect(widget).toHaveJSProperty('open',false);
  await summary.click();await expect(silver).toHaveAttribute('aria-pressed','true');
  expect(await page.evaluate(()=>window.__tierReads)).toBe(1);
});

test('R3 calendar AC961-CAL-TIER: disabled monthly benefits are not a mandatory tutorial step',async({page})=>{
  await open(page,'mixed',true);await page.locator('#closeCalendarDetailButton').click();
  await page.addScriptTag({url:secureOrigin+'/member/monthly-tier-benefits.js'});
  await page.evaluate(()=>{
    MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{supabaseUrl:'https://fixture.test',business:'merchant-a',membershipTierEnabled:false},'fixture',{lineUserId:'DEMO-CALENDAR',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'calendar');
  });
  await expect(page.locator('[data-member-monthly-tier-widget]')).toBeHidden();
  await page.locator('#openMemberTour').click();
  await expect(page.locator('#memberTourTitle')).toContainText('切換到下個月');
  await expect(page.locator('#memberTourProgress')).toHaveText('使用教學 1 / 6');
});

test('R3 calendar AC961-CAL-TIER: delayed or failed native tier reads cannot advance; empty successful retry can',async({page})=>{
  await open(page,'mixed',true);await page.locator('#closeCalendarDetailButton').click();
  await page.addScriptTag({url:secureOrigin+'/member/monthly-tier-benefits.js'});
  await page.evaluate(()=>{
    const request=MemberSystem.request;
    window.__tierReads=0;
    MemberSystem.request=(...args)=>{
      if(args[3]!=='user.member.monthly-tier-benefits')return request(...args);
      window.__tierReads++;
      return new Promise((resolve,reject)=>{window.__tierResult={resolve,reject};});
    };
    MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{supabaseUrl:'https://fixture.test',business:'merchant-a'},'fixture',{lineUserId:'DEMO-CALENDAR',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'calendar');
  });
  const widget=page.locator('[data-member-monthly-tier-widget]'),summary=widget.locator(':scope > summary');
  const status=widget.locator('[data-member-monthly-tier-status]'),next=page.locator('#memberTourNext');
  await page.locator('#openMemberTour').click();
  await summary.click();
  await expect(status).toHaveText('正在載入本月優惠…');
  await expect(next).toBeHidden();
  await page.evaluate(()=>window.__tierResult.reject(Object.assign(new Error('fixture offline'),{status:503})));
  await expect(status).toContainText('載入失敗');
  await expect(next).toBeHidden();
  await widget.locator('[data-member-monthly-tier-reload]').click();
  await expect(status).toHaveText('正在載入本月優惠…');
  await expect(next).toBeHidden();
  await page.evaluate(()=>window.__tierResult.resolve({month:'2026-12',tiers:[]}));
  await expect(status).toHaveText('本月尚無階級優惠資料');
  await expect(next).toBeVisible();
  await summary.click();
  await expect(widget).toHaveJSProperty('open',false);
  await expect(next).toBeHidden();
  await summary.click();
  await expect(next).toBeVisible();
  await next.click();
  await expect(page.locator('#memberTourTitle')).toContainText('切換到下個月');
  await page.locator('#memberTourDismiss').click();
  await expect(widget).toHaveJSProperty('open',false);
  expect(await page.evaluate(()=>window.__tierReads)).toBe(2);
});

for (const activation of ['click','Enter','Space']) test(activation === 'click'
  ? 'R3 calendar AC961-CAL-TIER: native nested privilege explanation opens and closes without blocking progress'
  : 'AC497-011 calendar: ' + activation + ' hands the next step to the actual month control', async ({page})=>{
  if (activation !== 'click') await page.setViewportSize({width:activation==='Enter'?320:1280,height:844});
  await open(page,'mixed',true);await page.locator('#closeCalendarDetailButton').click();
  await page.addScriptTag({url:secureOrigin+'/member/monthly-tier-benefits.js'});
  await page.evaluate(()=>{
    const request=MemberSystem.request;
    window.__tierReads=0;
    MemberSystem.request=async(...args)=>{
      if(args[3]!=='user.member.monthly-tier-benefits')return request(...args);
      window.__tierReads++;
      return {month:'2026-12',tiers:[
        {key:'general',label:'一般會員',offers:[],privileges:{activityBonusPercent:5,friendBookingBonusPercent:3}},
        {key:'silver',label:'銀級',offers:[],privileges:{activityBonusPercent:10}}
      ]};
    };
    MemberMonthlyTierBenefits.bind(document.querySelector('[data-member-monthly-tier-widget]'),{supabaseUrl:'https://fixture.test',business:'merchant-a'},'fixture',{lineUserId:'DEMO-CALENDAR',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'calendar');
  });
  const widget=page.locator('[data-member-monthly-tier-widget]');
  const summary=widget.locator(':scope > summary');
  const disclosure=widget.locator('summary[aria-label="會員活動服務時數加成：查看說明"]');
  const next=page.locator('#memberTourNext');
  await summary.click();
  await expect(disclosure).toBeVisible();
  await summary.click();
  await page.locator('#openMemberTour').click();
  await summary.click();
  await expect(next).toBeVisible();
  await disclosure.click();
  await expect(disclosure.locator('..')).toHaveJSProperty('open',true);
  await expect(next).toBeVisible();
  await disclosure.click();
  await expect(disclosure.locator('..')).toHaveJSProperty('open',false);
  await expect(next).toBeVisible();
  // A second actual disclosure is left open for the original snapshot restore.
  await widget.locator('summary[aria-label="好友預約服務時數加成：查看說明"]').click();
  await expect(next).toBeVisible();
  const month = page.locator('#monthTitle'), originalMonth = await month.textContent();
  const monthButton = page.locator('#nextMonthButton');
  if (activation === 'click') await next.click();
  else {
    await next.focus();
    await page.keyboard.press(activation);
  }
  await expect(page.locator('#memberTourTitle')).toContainText('切換到下個月');
  await expect(month).toHaveText(originalMonth);
  if (activation === 'click') await expect(monthButton).not.toBeFocused();
  else {
    await expect(monthButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(month).not.toHaveText(originalMonth);
    await expect(page.locator('#memberTourTitle')).toContainText('切換到上個月');
  }
  await page.locator('#memberTourDismiss').click();
  await expect(month).toHaveText(originalMonth);
  await expect(page.locator('#openMemberTour')).toBeFocused();
  await expect(widget).toHaveJSProperty('open',false);
  await summary.click();
  await expect(widget.locator('details.member-monthly-privilege-explanation[open]')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__tierReads)).toBe(1);
});
