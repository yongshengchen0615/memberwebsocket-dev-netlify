const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/pointcard-ticket-scope-fixture') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><span id="ticketSummary"></span><div id="ticketList"></div><script src="/points/pointcard-ticket-overview.js"></script></html>');
      return;
    }
    if (url.pathname === '/functions/v1/pointcard-extension-api') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, data: { maxTicketsPerRedemption: 2 } }));
      return;
    }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

test.afterAll(async () => new Promise((resolve) => server.close(resolve)));

async function setup(page, emptyFirst = false) {
  await page.goto(base + '/pointcard-ticket-scope-fixture');
  await page.evaluate(async ({ emptyFirst }) => {
    window.MemberUI = {
      pointTicketDetails({ pointCost }) {
        const span = document.createElement('span');
        span.textContent = '需要 ' + pointCost + ' 點';
        return span;
      }
    };
    window.TicketBookingSelections = { createTicketReservationDisclosure: () => null };
    const offer = (card, title) => ({
      rewardDbId: 'reward-' + card, rewardTitle: title, thresholdStamps: 5,
      rewardType: 'coupon', rewardDescription: '可兌換'
    });
    const ticket = (card, title) => ({
      ticketId: 'ticket-' + card, rewardId: 'reward-' + card,
      ticketTitle: title, thresholdStamps: 5, ticketType: 'coupon',
      eligibleBookings: [{ bookingId: 'booking-' + card }], status: 'available'
    });
    window.qaSnapshot = {
      cards: [
        { cardId: 'card-a', title: '身體集點卡', availableStamps: 10, status: 'active',
          rewards: emptyFirst ? [] : [offer('a', '共同票券')] },
        { cardId: 'card-b', title: '足部集點卡', availableStamps: 10, status: 'active',
          rewards: [offer('b', '共同票券')] }
      ],
      cardDetails: {
        'card-a': { tickets: [ticket('a', '共同票券')] },
        'card-b': { tickets: [ticket('b', '共同票券')] }
      }
    };
    await window.PointCardTicketOverview.initialize({
      config: { supabaseUrl: location.origin, supabasePublishableKey: 'qa' },
      idToken: 'qa-isolated'
    });
    window.dispatchEvent(new CustomEvent('pointcard:active-changed', { detail: { cardId: 'card-a' } }));
    window.PointCardTicketOverview.renderSnapshot(window.qaSnapshot);
  }, { emptyFirst });
}

test('AC-001/002: one active card shows only its tickets and summary even with identical ticket titles', async ({ page }) => {
  await setup(page);
  await expect(page.locator('.ticket-overview-group')).toHaveCount(1);
  await expect(page.locator('.ticket-overview-group-heading h3')).toHaveText('身體集點卡');
  await expect(page.locator('#ticketSummary')).toContainText('共 1 個票券節點');
  await expect(page.locator('input[data-ticket-select="ticket-a"]')).toHaveCount(1);
  await expect(page.locator('input[data-ticket-select="ticket-b"]')).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pointcard:active-changed', { detail: { cardId: 'card-b' } })));
  await expect(page.locator('.ticket-overview-group')).toHaveCount(1);
  await expect(page.locator('.ticket-overview-group-heading h3')).toHaveText('足部集點卡');
  await expect(page.locator('#ticketSummary')).toContainText('共 1 個票券節點');
  await expect(page.locator('input[data-ticket-select="ticket-b"]')).toHaveCount(1);
  await expect(page.locator('input[data-ticket-select="ticket-a"]')).toHaveCount(0);
});

test('AC-003: card switching clears old ticket selection and never carries its spending to another card', async ({ page }) => {
  await setup(page);
  await page.locator('input[data-ticket-select="ticket-a"]').check();
  await expect(page.locator('[data-ticket-selection]')).toContainText('已選 1');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pointcard:active-changed', { detail: { cardId: 'card-b' } })));
  await expect(page.locator('[data-ticket-selection]')).toContainText('尚未選擇票券');
  await expect(page.locator('input[data-ticket-select="ticket-b"]')).not.toBeChecked();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pointcard:active-changed', { detail: { cardId: 'card-a' } })));
  await expect(page.locator('input[data-ticket-select="ticket-a"]')).not.toBeChecked();
});

test('AC-004: active card without rewards stays empty instead of showing another card\'s tickets', async ({ page }) => {
  await setup(page, true);
  await expect(page.locator('.ticket-overview-group')).toHaveCount(0);
  await expect(page.locator('#ticketSummary')).toContainText('尚未設定票券節點');
  await expect(page.locator('#ticketList')).not.toContainText('足部集點卡');
});

for (const width of [320,1280]) test('AC447-005: shared daily point ticket allowance and release at '+width+'px', async ({page}) => {
  await page.setViewportSize({width,height:800});
  let remaining=1;
  const requests=[];
  await page.route('**/functions/v1/pointcard-extension-api', route=>{
    requests.push(route.request().postDataJSON().operation);
    return route.fulfill({json:{ok:true,data:{maxTicketsPerRedemption:2,pointTicketRemaining:remaining}}});
  });
  await setup(page);
  await expect(page.locator('#ticketSummary')).toContainText('每日上限 2 張・今日剩餘 1 張');
  await page.locator('[data-ticket-select="ticket-a"]').check();
  await expect(page.locator('[data-ticket-selection]')).toContainText('今日還可選 0 張');
  remaining=0;
  await page.evaluate(()=>window.PointCardTicketOverview.refreshSettings());
  await expect(page.locator('[data-ticket-select="ticket-a"]')).not.toBeChecked();
  await expect(page.locator('[data-ticket-select="ticket-a"]')).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('pointcard:active-changed',{detail:{cardId:'card-b'}})));
  await expect(page.locator('[data-ticket-select="ticket-b"]')).toBeDisabled();
  await expect(page.locator('#ticketSummary')).toContainText('今日剩餘 0 張');
  remaining=1;
  await page.evaluate(()=>window.PointCardTicketOverview.refreshSettings());
  await expect(page.locator('[data-ticket-select="ticket-b"]')).toBeEnabled();
  expect(requests).toEqual(Array(3).fill('member.settings.get'));
});
