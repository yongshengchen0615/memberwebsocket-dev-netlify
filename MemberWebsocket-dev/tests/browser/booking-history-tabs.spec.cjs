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
  "    actions.append(editButton);",
  "    card.append(heading, details, totals, actions);",
  "    return card;",
  "  }));",
  "  window.BookingMemberUI.organizeBookingHistory();",
  "};",
  "window.addEventListener('DOMContentLoaded', () => {",
  "  document.getElementById('bookingView').classList.remove('hidden');",
  "  document.getElementById('bookingDayModal').classList.remove('hidden');",
  "  window.renderFixtureHistory(['pending', 'confirmed', 'cancel_requested', 'completed', 'cancelled', 'rejected', 'no_show']);",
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
  test('member booking tabs count, switch and retain selection at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 840 });
    await page.goto(baseUrl + '/booking/');
    const tabs = page.locator('#bookingList [role="tablist"]');
    await expect(tabs.getByRole('tab')).toHaveCount(4);
    for (const [key, count] of [['reserved', '3 筆'], ['completed', '1 筆'], ['cancelled', '2 筆'], ['no_show', '1 筆']]) {
      await expect(tabs.locator('[data-booking-tab="' + key + '"] .booking-history-tab-count')).toHaveText(count);
    }
    // Reorganizing existing grouped markup must not silently drop bookings.
    await page.evaluate(() => window.BookingMemberUI.organizeBookingHistory());
    await expect(tabs.getByRole('tab')).toHaveCount(4);
    await expect(page.locator('#bookingHistoryPanel-reserved .booking-item')).toHaveCount(3);
    await expect(page.locator('#bookingHistoryPanel-reserved')).toBeVisible();
    await expect(page.locator('#bookingHistoryPanel-no_show')).toBeHidden();
    await tabs.locator('[data-booking-tab="no_show"]').click();
    await expect(page.locator('#bookingHistoryPanel-no_show .booking-item')).toHaveCount(1);
    await expect(page.locator('#bookingHistoryPanel-no_show')).toBeVisible();
    await expect(page.locator('#bookingHistoryPanel-reserved')).toBeHidden();
    await expect(tabs.locator('[data-booking-tab="no_show"]')).toHaveAttribute('aria-selected', 'true');

    await page.evaluate(() => window.renderFixtureHistory(['confirmed', 'completed', 'completed', 'no_show']));
    await expect(tabs.locator('[data-booking-tab="reserved"] .booking-history-tab-count')).toHaveText('1 筆');
    await expect(tabs.locator('[data-booking-tab="completed"] .booking-history-tab-count')).toHaveText('2 筆');
    await expect(tabs.locator('[data-booking-tab="no_show"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#bookingHistoryPanel-no_show .booking-item')).toHaveCount(1);
    const bounds = await tabs.evaluate((element) => ({
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(bounds.viewport + 1);
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.viewport + 1);

    const noShow = tabs.locator('[data-booking-tab="no_show"]');
    await noShow.focus();
    await noShow.press('Home');
    await expect(tabs.locator('[data-booking-tab="reserved"]')).toHaveAttribute('aria-selected', 'true');
    await tabs.locator('[data-booking-tab="reserved"]').press('ArrowRight');
    await expect(tabs.locator('[data-booking-tab="completed"]')).toHaveAttribute('aria-selected', 'true');
    await page.locator('#bookingHistoryPanel-completed .booking-item-top').first().click();
    await expect(page.locator('#bookingHistoryPanel-completed .booking-item').first()).toHaveClass(/is-expanded/);
  });
}

test('booking-specific links open the matching status tab', async ({ page }) => {
  await page.goto(baseUrl + '/booking/?bookingId=no_show-6');
  await expect(page.locator('[data-booking-tab="no_show"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#bookingHistoryPanel-no_show .booking-detail-target')).toHaveCount(1);
});


test('selected-scope runner executes every booking history tab and rejects a wrong badge', async ({page}) => {
  await page.goto(baseUrl + '/booking/');
  await expect(page.locator('#bookingHistoryTab-reserved')).toBeVisible();
  await page.evaluate(() => history.replaceState(null,'','/MemberWebsocket-dev/booking/'));
  await page.evaluate(fs.readFileSync(path.join(root,'user-test-control.js'),'utf8').replace(
    '  window.MemberUserTestControl =','  window.scopeProbe={bookingHistoryTabsCase};\n  window.MemberUserTestControl ='));
  expect((await page.evaluate(() => scopeProbe.bookingHistoryTabsCase())).status).toBe('passed');
  await page.locator('#bookingHistoryTab-completed .booking-history-tab-count').evaluate(node => node.textContent='99 筆');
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
    const cards = page.locator('#bookingHistoryPanel-reserved .booking-item');
    await expect(cards).toHaveCount(3);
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
      const first = page.locator('#bookingHistoryPanel-reserved .booking-item').first();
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
    const first = page.locator('#bookingHistoryPanel-reserved .booking-item').first();
    const second = page.locator('#bookingHistoryPanel-reserved .booking-item').nth(1);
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
    const first = page.locator('#bookingHistoryPanel-reserved .booking-item').first();
    const second = page.locator('#bookingHistoryPanel-reserved .booking-item').nth(1);
    const disclosure = first.locator(':scope > details.booking-history-native');
    const summary = disclosure.locator(':scope > summary');
    await expect(disclosure).not.toHaveAttribute('open');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(first.locator('details.booking-history-native > .booking-history-body > .booking-actions')).toBeHidden();
    await summary.tap();
    await expect(disclosure).toHaveAttribute('open', '');
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(first.locator('details.booking-history-native > .booking-history-body > .booking-actions')).toBeVisible();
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
