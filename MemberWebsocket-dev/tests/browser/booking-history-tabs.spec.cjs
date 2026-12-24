const { test, expect, devices } = require('playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
let server;
let baseUrl;

const fixtureScript = [
  "window.BookingSystem = { memberProfile: async () => ({}), request: async () => ({}) };",
  "window.MembershipProgress = { render() {} };",
  "window.renderFixtureHistory = function(statuses) {",
  "  const list = document.getElementById('bookingList');",
  "  list.replaceChildren(...statuses.map((status, index) => {",
  "    const card = document.createElement('article');",
  "    card.className = 'booking-item status-' + status;",
  "    card.dataset.bookingId = status + '-' + index;",
  "    if (new URLSearchParams(location.search).get('bookingId') === card.dataset.bookingId) card.classList.add('booking-detail-target');",
  "    const heading = document.createElement('div');",
  "    heading.className = 'booking-item-top';",
  "    heading.textContent = '預約 ' + status + ' ' + index;",
  "    const badge = document.createElement('span');",
  "    badge.className = 'status-badge';",
  "    badge.textContent = status === 'confirmed' ? '已確認' : '等待管理端確認';",
  "    heading.appendChild(badge);",
  "    const details = document.createElement('p');",
  "    details.textContent = '預約明細 ' + index;",
  "    const totals = document.createElement('div');",
  "    totals.className = 'member-booking-format-totals';",
  "    totals.textContent = '總服務時間 60 分鐘／總金額 NT$1,100';",
  "    const actions = document.createElement('div');",
  "    actions.className = 'booking-actions';",
  "    const editButton = document.createElement('button');",
  "    editButton.type = 'button';",
  "    editButton.textContent = '修改預約';",
  "    editButton.addEventListener('click', () => { card.dataset.editClicks = String(Number(card.dataset.editClicks || 0) + 1); });",
  "    actions.append(editButton);",
  "    card.append(heading, details, totals, actions);",
  "    return card;",
  "  }));",
  "  window.BookingMemberUI.organizeBookingHistory();",
  "};",
  "window.addEventListener('DOMContentLoaded', () => {",
  "  document.getElementById('bookingView').classList.remove('hidden');",
  "  document.getElementById('bookingDayModal').classList.remove('hidden');",
  "  window.renderFixtureHistory(['pending', 'confirmed']);",
  "});",
].join('\n');

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/booking/') {
      const html = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html.replace('</body>',
        '<script src="/booking-fixture.js" defer></script><script src="./member-ui.js" defer></script></body>'));
      return;
    }
    if (url.pathname === '/booking-fixture.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      response.end(fixtureScript);
      return;
    }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'application/javascript' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => new Promise((resolve) => server.close(resolve)));
test.beforeEach(async ({ page }) => {
  await page.route('https://**', (route) => route.abort());
});

for (const width of [320, 390, 1280]) {
  test('active booking cards are readable without tabs at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 840 });
    await page.goto(baseUrl + '/booking/');
    const list = page.locator('#bookingList');
    await expect(list.getByRole('tablist')).toHaveCount(0);
    await expect(list.locator('.booking-item')).toHaveCount(2);
    await expect(list.getByText('等待管理端確認')).toBeVisible();
    await expect(list.getByText('已確認')).toBeVisible();
    await page.evaluate(() => window.BookingMemberUI.organizeBookingHistory());
    await expect(list.locator('.booking-item')).toHaveCount(2);
    await list.locator('summary').first().press('Enter');
    await expect(list.locator('.booking-item').first()).toHaveClass(/is-expanded/);
    const bounds = await list.evaluate(element => ({
      left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right,
      viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(bounds.viewport + 1);
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.viewport + 1);
  });
}

test('booking-specific links keep the matching active card target', async ({ page }) => {
  await page.goto(baseUrl + '/booking/?bookingId=confirmed-1');
  await expect(page.locator('#bookingList .booking-detail-target')).toHaveAttribute('data-booking-id', 'confirmed-1');
});

test('selected-scope runner checks active cards and rejects a historical card', async ({page}) => {
  await page.goto(baseUrl + '/booking/');
  await expect(page.locator('#bookingList .booking-item').first()).toBeVisible();
  await page.evaluate(() => history.replaceState(null,'','/MemberWebsocket-dev/booking/'));
  await page.evaluate(fs.readFileSync(path.join(root,'user-test-control.js'),'utf8').replace(
    '  window.MemberUserTestControl =','  window.scopeProbe={bookingHistoryTabsCase};\n  window.MemberUserTestControl ='));
  expect((await page.evaluate(() => scopeProbe.bookingHistoryTabsCase())).status).toBe('passed');
  await page.evaluate(() => window.renderFixtureHistory(['pending','completed']));
  expect((await page.evaluate(() => scopeProbe.bookingHistoryTabsCase())).status).toBe('failed');
});

test('AC-BOOK-MOBILE-001: native touch targets expand just one booking and ignore action buttons', async ({ browser }) => {
  // Device emulation enables a real Chromium touch input path, not a JS .click() simulation.
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
  });
  try {
    const page = await context.newPage();
    await page.route('https://**', (route) => route.abort());
    await page.goto(baseUrl + '/booking/');
    const cards = page.locator('#bookingList .booking-item');
    await expect(cards).toHaveCount(2);
    const first = cards.first();
    const second = cards.nth(1);
    const firstHeader = first.locator(':scope > details.booking-history-native > summary');
    const secondHeader = second.locator(':scope > details.booking-history-native > summary');
    const secondTotals = second.locator(':scope > .member-booking-format-totals');

    await expect(firstHeader).toHaveAttribute('aria-expanded', 'false');
    await firstHeader.tap();
    await expect(first).toHaveClass(/is-expanded/);
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'true');
    await expect(first.locator('details.booking-history-native > .booking-history-body > p').first()).toBeVisible();

    await secondHeader.tap();
    await expect(first).not.toHaveClass(/is-expanded/);
    await expect(second).toHaveClass(/is-expanded/);
    await expect(secondHeader).toHaveAttribute('aria-expanded', 'true');

    await second.locator('.booking-actions button').tap();
    await expect(second).toHaveClass(/is-expanded/);
    await secondTotals.tap();
    await expect(second).not.toHaveClass(/is-expanded/);

    await secondHeader.focus();
    await secondHeader.press('Enter');
    await expect(second).toHaveClass(/is-expanded/);
    await secondHeader.press('Space');
    await expect(second).not.toHaveClass(/is-expanded/);
  } finally {
    await context.close();
  }
});

test('AC-BOOK-ANDROID-001: Android Chrome and LINE-like WebView taps reach the visible summary', async ({ browser }) => {
  const pixel = devices['Pixel 7'];
  for (const lineLike of [false, true]) {
    const context = await browser.newContext({
      ...pixel,
      // Simulated LINE user agent, not a substitute for testing the LINE app on a real Android device.
      userAgent: lineLike ? pixel.userAgent + ' Line/15.0.0' : pixel.userAgent,
    });
    try {
      const page = await context.newPage();
      await page.route('https://**', (route) => route.abort());
      await page.goto(baseUrl + '/booking/');
      const first = page.locator('#bookingList .booking-item').first();
      const header = first.locator(':scope > .booking-item-top');
      const total = first.locator(':scope > .member-booking-format-totals');
      const headerButton = first.locator(':scope > details.booking-history-native > summary');
      await expect(headerButton).toHaveAttribute('aria-expanded', 'false');

      // Tap actual on-screen coordinates, as a finger would, rather than invoke .click().
      for (const surface of [headerButton, total]) {
        const target = surface;
        await target.scrollIntoViewIfNeeded();
        const rect = await target.boundingBox();
        expect(rect).toBeTruthy();
        const x = rect.x + Math.min(rect.width / 2, 70);
        const y = rect.y + rect.height / 2;
        const hit = await page.evaluate(([left, top]) => {
          const element = document.elementFromPoint(left, top);
          return { summary: Boolean(element?.closest('summary.booking-history-summary, .member-booking-format-totals')) };
        }, [x, y]);
        expect(hit.summary).toBe(true);
        expect(await target.evaluate((element) => getComputedStyle(element).touchAction)).toBe('manipulation');
        await page.touchscreen.tap(x, y);
      }
      await expect(first).not.toHaveClass(/is-expanded/);
      await expect(headerButton).toHaveAttribute('aria-expanded', 'false');

      // Scrolling must not open the card; a subsequent finger tap must still work.
      await page.evaluate(() => window.scrollTo(0, 220));
      await expect(first).not.toHaveClass(/is-expanded/);
      await headerButton.tap();
      await expect(first).toHaveClass(/is-expanded/);
      await headerButton.tap();
      await expect(first).not.toHaveClass(/is-expanded/);
    } finally {
      await context.close();
    }
  }
});

test('AC-BOOK-SAMSUNG-002: Samsung Android 16 visible button works even when ancestor stops click bubbling', async ({ browser }) => {
  // Emulation only: Samsung/One UI 8 real-device LINE acceptance remains separate.
  const pixel = devices['Pixel 7'];
  const context = await browser.newContext({
    ...pixel, viewport: { width: 412, height: 915 }, deviceScaleFactor: 3,
    userAgent: pixel.userAgent.replace(/Android [^;)]*/, 'Android 16')
      .replace(/Pixel 7/g, 'SAMSUNG SM-S938B') + ' SamsungBrowser',
  });
  try {
    const page = await context.newPage();
    await page.route('https://**', (route) => route.abort());
    await page.goto(baseUrl + '/booking/');
    const first = page.locator('#bookingList .booking-item').first();
    const second = page.locator('#bookingList .booking-item').nth(1);
    const top = first.locator(':scope > .booking-item-top');
    const totals = first.locator(':scope > .member-booking-format-totals');
    const toggle = first.locator(':scope > details.booking-history-native > summary');
    await expect(toggle).toBeVisible();
    await expect(toggle).toContainText('展開預約詳細資料');
    await expect(first.locator('details.booking-history-native > summary')).toHaveCount(1);
    expect(await toggle.evaluate((node) => getComputedStyle(node).position)).toBe('static');
    expect((await toggle.boundingBox()).height).toBeGreaterThanOrEqual(44);

    // Reproduces old delegated-handler failure: #bookingList never receives click.
    await top.evaluate((node) => node.addEventListener('click', (event) => event.stopPropagation()));
    await totals.evaluate((node) => node.addEventListener('click', (event) => event.stopPropagation()));
    await toggle.tap();
    await expect(first).toHaveClass(/is-expanded/);
    await expect(toggle).toContainText('收合預約詳細資料');
    await totals.tap();
    await expect(first).not.toHaveClass(/is-expanded/);

    // A second card, rendered and rebound independently, remains functional.
    await second.locator(':scope > details.booking-history-native > summary').tap();
    await expect(second).toHaveClass(/is-expanded/);
    await toggle.tap();
    await expect(first).toHaveClass(/is-expanded/);
    await expect(second).not.toHaveClass(/is-expanded/);
  } finally {
    await context.close();
  }
});

test('AC-BOOK-NATIVE-003: match working multi-person details/summary disclosure with synchronized single-open cards', async ({ browser }) => {
  const context = await browser.newContext({ ...devices['Pixel 7'], viewport: {width:412,height:915} });
  try {
    const page = await context.newPage();
    await page.route('https://**', route => route.abort());
    await page.goto(baseUrl + '/booking/');
    const first = page.locator('#bookingList .booking-item').first();
    const second = page.locator('#bookingList .booking-item').nth(1);
    const disclosure = first.locator(':scope > details.booking-history-native');
    const summary = disclosure.locator(':scope > summary');
    await expect(disclosure).not.toHaveAttribute('open');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(first.locator(':scope > .booking-actions')).toBeVisible();
    await first.locator(':scope > .booking-actions button').tap();
    await expect(first).toHaveAttribute('data-edit-clicks', '1');
    await expect(disclosure).not.toHaveAttribute('open');
    const receipt = await first.evaluate(card => { const row = document.createElement('div'); row.className='booking-actions booking-receipt-card-actions'; const button=document.createElement('button'); button.textContent='拍攝收據'; button.addEventListener('click',()=>{card.dataset.receiptClicks=String(Number(card.dataset.receiptClicks||0)+1);}); row.append(button); card.append(row); return true; });
    expect(receipt).toBe(true);
    await expect(first.getByRole('button', {name:'拍攝收據'})).toBeVisible();
    await first.getByRole('button', {name:'拍攝收據'}).tap();
    await expect(first).toHaveAttribute('data-receipt-clicks','1');
    await expect(disclosure).not.toHaveAttribute('open');
    await summary.tap();
    await expect(disclosure).toHaveAttribute('open', '');
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(first.locator(':scope > .booking-actions').first()).toBeVisible();
    await expect(first.locator('details.booking-history-native > .booking-history-body > .booking-actions')).toHaveCount(0);
    await second.locator(':scope > details.booking-history-native > summary').tap();
    await expect(disclosure).not.toHaveAttribute('open');
    await expect(second.locator(':scope > details.booking-history-native')).toHaveAttribute('open', '');
    await second.locator('.booking-actions button').tap();
    await expect(second.locator(':scope > details.booking-history-native')).toHaveAttribute('open', '');
    await second.locator(':scope > details.booking-history-native > summary').press('Enter');
    await expect(second.locator(':scope > details.booking-history-native')).not.toHaveAttribute('open');
    await second.locator(':scope > details.booking-history-native > summary').press('Space');
    await expect(second.locator(':scope > details.booking-history-native')).toHaveAttribute('open', '');
    await page.evaluate(() => window.BookingMemberUI.organizeBookingHistory());
    await expect(second.locator(':scope > details.booking-history-native')).toHaveAttribute('open', '');
  } finally {
    await context.close();
  }
});

for (const [width,height,theme] of [[320,520,'light'],[390,600,'dark'],[1280,840,'light']]) {
  test(`AC-BOOK-HISTORY-RECEIPT-ORDER: real receipt decoration keeps all quick actions above details at ${width}px ${theme}`, async ({page})=>{
    await page.setViewportSize({width,height});
    await page.goto(baseUrl+'/booking/');
    const card=page.locator('#bookingList .booking-item.status-confirmed');
    const details=card.locator(':scope > details.booking-history-native');
    const summary=details.locator(':scope > summary');
    await expect(summary).toBeVisible();
    await page.evaluate(theme=>{
      document.documentElement.dataset.theme=theme;
      window.bookingReceiptFixtureRows=[{bookingId:'confirmed-1',updatedAt:'2026-12-24T00:00:00Z',canSubmitReceipt:true,receipt:{status:'awaiting_review'}}];
      window.BookingSystem.getSession=()=>({config:{},idToken:'fixture'});
      window.BookingSystem.request=async()=>({bookings:window.bookingReceiptFixtureRows});
      window.BookingBenefits={getItems:()=>[]};
    },theme);
    // Load the unchanged production asset from the existing same-origin fixture server.
    // The real page CSP permits self, not inline scripts.
    await page.addScriptTag({url:baseUrl+'/booking/booking-receipt.js'});
    await summary.press('Enter');
    await expect(details).toHaveAttribute('open','');
    await page.evaluate(()=>window.BookingReceipts.refresh());
    const receipt=card.getByRole('button',{name:'重新拍攝並覆蓋收據'});
    await expect(receipt).toBeVisible();
    await expect(summary).toBeFocused();
    const layout=async()=>card.evaluate(el=>{
      const disclosure=el.querySelector(':scope > details.booking-history-native');
      const summary=disclosure.firstElementChild;
      const rows=[...el.querySelectorAll(':scope > .booking-actions')];
      return {afterAll:el.lastElementChild===disclosure&&rows.every(row=>row.compareDocumentPosition(disclosure)&Node.DOCUMENT_POSITION_FOLLOWING),
        buttonsAbove:rows.every(row=>row.getBoundingClientRect().bottom<=summary.getBoundingClientRect().top+1),
        contentBelow:disclosure.querySelector('.booking-history-body').getBoundingClientRect().top>=summary.getBoundingClientRect().bottom-1,
        fits:el.scrollWidth<=el.clientWidth+1};
    });
    expect(await layout()).toEqual({afterAll:true,buttonsAbove:true,contentBelow:true,fits:true});
    await page.evaluate(()=>window.BookingReceipts.refresh());
    await expect(receipt).toHaveCount(1);await expect(summary).toBeFocused();
    await summary.press('Space');await expect(details).not.toHaveAttribute('open');
    await expect(receipt).toBeVisible();
    await expect(details.locator('.booking-history-body .booking-receipt-status')).not.toBeVisible();
    await card.getByRole('button',{name:'修改預約'}).click();
    await expect(details).not.toHaveAttribute('open');
    await expect(card).toHaveAttribute('data-edit-clicks','1');
    await page.evaluate(()=>{window.bookingReceiptFixtureRows=[];return window.BookingReceipts.refresh();});
    await expect(receipt).toHaveCount(0);await expect(card.getByRole('button',{name:'修改預約'})).toBeVisible();
  });
}
