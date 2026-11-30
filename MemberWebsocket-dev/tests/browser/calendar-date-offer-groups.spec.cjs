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
let server, base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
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
      + 'window.MemberSystem={bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=>"fixture",request:async()=>({profile:{displayName:"測試會員",tierKey:"general"},items:window.__fixtureItems,ongoingTickets:[]}),subscribeRealtime(){return ()=>{}}};'
      + 'window.MembershipProgress={render(){}};window.MemberMonthlyTierBenefits={bind(){}};window.BusinessContext={slug:"merchant-a"};'
      + 'document.getElementById("calendarView").classList.add("hidden");document.getElementById("calendarDetailModal").classList.add("hidden");'
      + '</script><script src="/calendar/app.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

const secureOrigin = 'https://calendar-test.example';

async function open(page, which) {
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
  await page.goto(secureOrigin + '/calendar/?case=' + which);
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
