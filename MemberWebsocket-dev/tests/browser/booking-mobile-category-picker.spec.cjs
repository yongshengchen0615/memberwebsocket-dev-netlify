const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function category(label, key, count = 8) {
  const choices = Array.from({ length: count }, (_, index) =>
    '<article class="service-choice"><strong>' + label + ' ' + (index + 1) +
    '</strong><button type="button" class="service-add-button">增加</button></article>').join('');
  return '<section class="service-info service-type-group booking-service-category" data-service-category="' + key + '">' +
    '<strong>' + label + '（' + count + '）</strong>' +
    '<div class="service-picker">' + choices + '</div></section>';
}

async function mount(page, width) {
  await page.setViewportSize({ width, height: 844 });
  await page.setContent('<!doctype html><html lang="zh-Hant"><meta name="viewport" content="width=device-width, initial-scale=1"><body>' +
    '<main id="bookingView"><section id="appointmentPanel" class="booking-selection-modal" role="dialog">' +
    '<div class="booking-selection-modal-card"><header class="booking-selection-modal-heading"><h2>預約</h2></header>' +
    '<div class="booking-selection-modal-body">' +
    '<div style="height:320px"></div><fieldset class="service-picker-fieldset"><legend>可選預約項目</legend>' +
    '<div id="servicePicker" class="service-picker">' + category('腳底', '腳底', 16) + category('身體指壓', '身體指壓') + '</div></fieldset>' +
    '<div id="otherParticipant"><div id="extraPicker" class="service-picker">' + category('修腳', '修腳', 3) + '</div></div><div style="height:560px"></div>' +
    '</div><footer class="booking-selection-modal-footer"><button id="submitBookingButton">確認預約</button></footer></div></section></main></body></html>');
  await page.addStyleTag({ content: read('booking/styles.css') });
  await page.addStyleTag({ content: read('booking/calendar-flow.css') });
  await page.addStyleTag({ content: read('booking/booking-mobile.css') });
  await page.addStyleTag({ content: read('booking/service-category-picker.css') });
  await page.addStyleTag({ content: [
    '#appointmentPanel { max-width: 600px; }',
    '.service-choice { min-height: 65px; }',
    '.service-picker-fieldset { margin: 0; }',
  ].join('\n') });
  await page.addScriptTag({ content: read('booking/service-category-picker.js') });
  await page.evaluate(() => {
    BookingServiceCategoryPicker.enhance(document.querySelector('#servicePicker'), 0);
    BookingServiceCategoryPicker.enhance(document.querySelector('#extraPicker'), 1);
  });
}

test('AC-001/002 mobile Chromium: expanded categories show the entire catalog in the existing form scroll', async ({ page }) => {
  await mount(page, 390);
  const first = page.locator('#servicePicker > .booking-service-category').first();
  const second = page.locator('#servicePicker > .booking-service-category').nth(1);
  const firstButton = first.locator(':scope > .service-category-trigger');
  const firstChoices = first.locator(':scope > .service-picker');
  const secondButton = second.locator(':scope > .service-category-trigger');

  await expect(firstButton).toBeVisible();
  await expect(firstButton).toContainText('腳底（16）');
  await expect(firstButton).toHaveAttribute('aria-expanded', 'false');
  await expect(firstChoices).toBeHidden();
  expect(await firstButton.getAttribute('aria-controls')).toBe(await firstChoices.getAttribute('id'));

  await firstButton.click();
  await expect(firstButton).toHaveAttribute('aria-expanded', 'true');
  await expect(firstChoices).toBeVisible();
  await expect(firstChoices).toHaveCSS('overflow-y', 'visible');
  const formBody = page.locator('.booking-selection-modal-body');
  const options = firstChoices.getByRole('button', { name: '增加' });
  await expect(options).toHaveCount(16);
  expect(await firstChoices.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  await expect(options.last()).not.toBeInViewport();
  await page.evaluate(() => {
    window.lastItemClicks = 0;
    document.querySelector('#servicePicker > section .service-choice:last-child button')
      .addEventListener('click', () => window.lastItemClicks++);
  });
  await options.last().click();
  expect(await page.evaluate(() => window.lastItemClicks)).toBe(1);
  expect(await formBody.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await firstChoices.evaluate(node => node.scrollTop)).toBe(0);
  await expect(page.getByRole('button', { name: '確認預約' })).toBeInViewport();

  await secondButton.click();
  await expect(firstChoices).toBeHidden();
  await expect(secondButton).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(secondButton).toHaveAttribute('aria-expanded', 'false');
  await expect(secondButton).toBeFocused();
});

test('AC-003 mobile Chromium: category state is independent per participant and survives re-render', async ({ page }) => {
  await mount(page, 390);
  const first = page.locator('#servicePicker > .booking-service-category').first();
  const extra = page.locator('#extraPicker > .booking-service-category').first();
  await first.locator('.service-category-trigger').click();
  await extra.locator('.service-category-trigger').click();
  await expect(first).toHaveAttribute('data-service-category-open', 'true');
  await expect(extra).toHaveAttribute('data-service-category-open', 'true');
  // Simulate actual participant card replacement, not enhancing an existing row twice.
  await page.evaluate((markup) => {
    const root = document.querySelector('#servicePicker');
    root.innerHTML = markup;
    BookingServiceCategoryPicker.enhance(root, 0);
  }, category('腳底', '腳底') + category('身體指壓', '身體指壓'));
  await expect(first).toHaveAttribute('data-service-category-open', 'true');
  await expect(extra).toHaveAttribute('data-service-category-open', 'true');
});

test('AC-006 mobile Chromium: opening a category aligns its own title at the top of the modal body', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page, 390);
  const heading = page.getByRole('button', { name: '身體指壓（8）' });
  const topOffset = () => heading.evaluate(node =>
    node.getBoundingClientRect().top - node.closest('.booking-selection-modal-body').getBoundingClientRect().top);
  await expect(heading).toBeInViewport();
  expect(await topOffset()).toBeGreaterThan(200);
  await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded','true');
  await expect.poll(topOffset).toBeGreaterThanOrEqual(0);
  await expect.poll(topOffset).toBeLessThan(24);
  await expect(heading).toBeFocused();
  await expect(page.getByRole('button',{name:'確認預約'})).toBeInViewport();
  await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded','false');
  await expect(page.locator('#servicePicker .service-picker:visible')).toHaveCount(0);
});

test('AC-008 mobile Chromium: closed and replaced category triggers cannot scroll later', async ({ page }) => {
  await mount(page, 390);
  const results = await page.evaluate(() => {
    const requests = [];
    const scrolls = [];
    const originalFrame = window.requestAnimationFrame;
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    window.requestAnimationFrame = callback => requests.push(callback);
    HTMLElement.prototype.scrollIntoView = function () { scrolls.push(this.textContent); };
    try {
      const [a,b] = document.querySelectorAll('#servicePicker .service-category-trigger');
      a.click();
      a.click();
      requests.shift()();
      b.click();
      b.remove();
      requests.shift()();
      return scrolls;
    } finally {
      window.requestAnimationFrame = originalFrame;
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });
  expect(results).toEqual([]);
});

test('AC-005 desktop Chromium: original full service list remains visible', async ({ page }) => {
  await mount(page, 1280);
  const categories = page.locator('#servicePicker > .booking-service-category');
  await expect(categories).toHaveCount(2);
  await expect(categories.first().locator(':scope > .service-category-trigger')).toBeHidden();
  await expect(categories.first().locator(':scope > .service-picker')).toBeVisible();
  await expect(categories.nth(1).locator(':scope > .service-picker')).toBeVisible();
  await expect(page.locator('#servicePicker .service-add-button')).toHaveCount(24);
});

test('doubled text keeps the long service and confirmation controls readable and clickable',async({page})=>{
 await mount(page,320);
 const trigger=page.locator('#servicePicker .service-category-trigger').first();
 const footer=page.locator('#submitBookingButton');
 await page.evaluate(()=>{
  document.querySelector('#appointmentPanel h2').textContent='修改這一次的預約項目與預約時間';
  document.querySelector('#submitBookingButton').textContent='確認本次預約內容並送出';
  for(const active of document.querySelectorAll('#appointmentPanel h2,#appointmentPanel legend,#appointmentPanel button')){
   active.dataset.normalFont=getComputedStyle(active).fontSize;
  }
  for(const active of document.querySelectorAll('[data-normal-font]'))active.style.fontSize=(2*parseFloat(active.dataset.normalFont))+'px';
  window.buttonClicked=false;
  document.querySelector('#submitBookingButton').onclick=()=>{window.buttonClicked=true;};
 });
 await trigger.click();
 await expect(trigger).toHaveAttribute('aria-expanded','true');
 expect(await footer.evaluate(b=>{
  const box=b.getBoundingClientRect();
  return document.documentElement.scrollWidth<=innerWidth&&box.left>=0&&box.right<=innerWidth+1
   &&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1;
 })).toBe(true);
 await footer.click();
 expect(await page.evaluate(()=>window.buttonClicked)).toBe(true);
});

test('per-item points wrap at 320px with large text and follow keyboard open and close', async ({ page }) => {
  await mount(page, 320);
  await page.addScriptTag({ content: read('booking/common.js') });
  const cardTitle = '腳底集點卡：測試手機大字模式閱讀與換行及實際比例';
  const first = page.locator('#servicePicker > .booking-service-category').first();
  const trigger = first.locator(':scope > .service-category-trigger');
  const choice = first.locator('.service-choice').first();
  const ineligibleHasBadge = await choice.evaluate((row, pointCardTitle) => {
    document.documentElement.style.fontSize = '22px';
    window.BusinessContext = { allows: name => name === 'points' };
    const service = { serviceType: '腳底', durationMinutes: 60, countsTowardMembership: true };
    const rewards = [{ serviceType: '腳底', pointCardId: 'foot', pointCardTitle,
      minutesPerPoint: 60, rewardAvailable: true, rewardExpiresOn: null }];
    // Match createServiceChoiceRow: the badge follows the service details inside the item.
    row.querySelector('strong').outerHTML =
      '<div class="service-choice-main"><span><strong>腳底服務</strong><small>服務 60 分鐘 · $600</small></span></div>';
    const text = row.querySelector('.service-choice-main > span');
    text.append(BookingSystem.createBookingItemReward(service, rewards, true, '2027-01-03'));
    return BookingSystem.createBookingItemReward(service, rewards, false, '2027-01-03') !== null;
  }, cardTitle);
  expect(ineligibleHasBadge).toBe(false);
  const badge = choice.locator('.booking-item-reward');
  await expect(badge).toHaveCount(1);
  await expect(badge).toBeHidden();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.focus();
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText(cardTitle + ' +1 點');
  expect(await badge.evaluate(el => {
    const meta = el.previousElementSibling;
    return parseFloat(getComputedStyle(el).fontSize) > parseFloat(getComputedStyle(meta).fontSize);
  })).toBe(true);
  // The badge uses a fixed px size, so enlarging the root alone would not exercise text scaling.
  await badge.evaluate(el => { el.style.fontSize = 2 * parseFloat(getComputedStyle(el).fontSize) + 'px'; });
  await expect(badge).toBeInViewport({ ratio: 1 });
  expect(await badge.evaluate(el => {
    const box = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = [...range.getClientRects()];
    return lines.at(-1).top > lines[0].top && lines.every(line =>
      line.left >= box.left && line.right <= box.right && line.top >= box.top && line.bottom <= box.bottom);
  })).toBe(true);
  expect(await badge.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  expect(await badge.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth
      && el.previousElementSibling.getBoundingClientRect().bottom <= box.top
      && box.bottom <= el.closest('.service-choice').querySelector('button').getBoundingClientRect().top;
  })).toBe(true);
  await page.keyboard.press('Tab');
  await expect(choice.getByRole('button', { name: '增加' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(badge).toBeHidden();
  await expect(trigger).toBeFocused();
});
