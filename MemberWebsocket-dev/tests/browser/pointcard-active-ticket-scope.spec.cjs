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
      res.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/points/styles.css"><link rel="stylesheet" href="/points/pointcard-ticket-overview.css"><link rel="stylesheet" href="/ticket-booking-selections.css"><span id="ticketSummary"></span><div id="ticketList"></div><script src="/ticket-booking-choice.js"></script><script src="/ticket-live-location.js"></script><script src="/points/pointcard-ticket-overview.js"></script></html>');
      return;
    }
    if (url.pathname === '/functions/v1/pointcard-extension-api') {
      let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
        const operation=JSON.parse(body||'{}').operation;
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify(operation==='member.redeem'?{ok:false,error:{message:'隔離正常核銷測試',code:'QA_REDEEM'}}:{ok:true,data:{maxTicketsPerRedemption:2}}));
      });
      return;
    }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8' });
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

test('R3 native points redemption uses the original ticket, confirmed-booking selector and simulated GPS, never a real redeem',async({page})=>{
 const writes=[];page.on('request',request=>{if(request.url().includes('/pointcard-extension-api')&&request.postDataJSON()?.operation==='member.redeem')writes.push(request.postDataJSON());});
 await page.addInitScript(()=>{window.NativePointRedeemTutorialEnabled=true;window.qaGpsRequests=0;Object.defineProperty(navigator,'geolocation',{value:{watchPosition(){window.qaGpsRequests++;throw Error('No device GPS during practice');},getCurrentPosition(){window.qaGpsRequests++;throw Error('No device GPS during practice');}}});});
 page.on('dialog',dialog=>dialog.accept());
 await setup(page);
 await page.evaluate(()=>{const t=qaSnapshot.cardDetails['card-a'].tickets[0];t.eligibleBookings.push({bookingId:'booking-b',bookingDate:'2099-01-01',startTime:'10:30'});t.requiresLocation=true;t.redemptionLocations=[{name:'練習地點',latitude:22,longitude:120,radiusMeters:100}];PointCardTicketOverview.renderSnapshot(qaSnapshot);});
 const checkbox=page.locator('[data-ticket-select="ticket-a"]');await checkbox.check();
 expect(await page.evaluate(()=>window.NativePointRedeemPractice.start(()=>true))).toBe(true);await expect(checkbox).not.toBeChecked();
 await checkbox.check();await page.locator('.ticket-overview-use').click();
 const confirm=page.locator('.ticket-batch-confirm'),booking=page.locator('[data-ticket-booking-choice] select');
 await expect(confirm).toBeDisabled();await booking.selectOption('booking-a');await expect(confirm).toBeDisabled();
 await expect(page.locator('[data-live-location-status]')).toContainText('教學');
 await page.locator('[data-live-location-button]').click();await expect(confirm).toBeEnabled();
 await confirm.click();await expect(page.locator('[data-batch-title]')).toContainText('模擬使用完成');
 expect(await page.evaluate(()=>window.qaGpsRequests)).toBe(0);expect(writes).toEqual([]);
 await confirm.click();await expect(page.locator('#ticketBatchModal')).toBeHidden();await expect(page.locator('#ticketBatchModal')).toHaveCSS('display','none');await expect(checkbox).toBeChecked();
 await page.evaluate(()=>{qaSnapshot.cardDetails['card-a'].tickets[0].requiresLocation=false;PointCardTicketOverview.renderSnapshot(qaSnapshot);});
 await page.locator('.ticket-overview-use').click();await booking.selectOption('booking-a');await confirm.click();
 await expect(page.locator('[data-batch-message]')).toContainText('隔離正常核銷測試');expect(writes).toHaveLength(1);
});
test('R3 native point redemption closes when live booking eligibility disappears',async({page})=>{
 await page.addInitScript(()=>window.NativePointRedeemTutorialEnabled=true);await setup(page);
 expect(await page.evaluate(()=>window.NativePointRedeemPractice.start(()=>true))).toBe(true);
 await page.locator('[data-ticket-select="ticket-a"]').check();await page.locator('.ticket-overview-use').click();
 await expect(page.locator('#ticketBatchModal')).toBeVisible();
 await page.evaluate(()=>{qaSnapshot.cardDetails['card-a'].tickets[0].eligibleBookings=[];PointCardTicketOverview.renderSnapshot(qaSnapshot);});
 await expect(page.locator('#ticketBatchModal')).toBeHidden();await expect(page.locator('#ticketBatchModal')).toHaveCSS('display','none');await expect(page.locator('[data-ticket-select="ticket-a"]')).toBeDisabled();
});
