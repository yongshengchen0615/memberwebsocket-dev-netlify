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
    '<strong>' + label + '（' + count + '）</strong><small class="service-type-reward"></small>' +
    '<div class="service-picker">' + choices + '</div></section>';
}

async function mount(page, width) {
  await page.setViewportSize({ width, height: 844 });
  await page.setContent('<!doctype html><html lang="zh-Hant"><meta name="viewport" content="width=device-width, initial-scale=1"><body>' +
    '<main id="bookingView"><section id="appointmentPanel">' +
    '<fieldset class="service-picker-fieldset"><legend>可選預約項目</legend>' +
    '<div id="servicePicker" class="service-picker">' + category('腳底', '腳底') + category('身體指壓', '身體指壓') + '</div></fieldset>' +
    '<div id="otherParticipant"><div id="extraPicker" class="service-picker">' + category('修腳', '修腳', 3) + '</div></div>' +
    '</section></main></body></html>');
  await page.addStyleTag({ content: read('booking/styles.css') });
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

test('AC-001/002 mobile Chromium: category buttons replace long service lists with one bounded scroller', async ({ page }) => {
  await mount(page, 390);
  const first = page.locator('#servicePicker > .booking-service-category').first();
  const second = page.locator('#servicePicker > .booking-service-category').nth(1);
  const firstButton = first.locator(':scope > .service-category-trigger');
  const firstChoices = first.locator(':scope > .service-picker');
  const secondButton = second.locator(':scope > .service-category-trigger');

  await expect(firstButton).toBeVisible();
  await expect(firstButton).toContainText('腳底（8）');
  await expect(firstButton).toHaveAttribute('aria-expanded', 'false');
  await expect(firstChoices).toBeHidden();
  expect(await firstButton.getAttribute('aria-controls')).toBe(await firstChoices.getAttribute('id'));

  await firstButton.click();
  await expect(firstButton).toHaveAttribute('aria-expanded', 'true');
  await expect(firstChoices).toBeVisible();
  await expect(firstChoices).toHaveCSS('overflow-y', 'auto');
  const height = await firstChoices.evaluate(node => node.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(0);
  expect(height).toBeLessThanOrEqual(341);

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

test('AC-005 desktop Chromium: original full service list remains visible', async ({ page }) => {
  await mount(page, 1280);
  const categories = page.locator('#servicePicker > .booking-service-category');
  await expect(categories).toHaveCount(2);
  await expect(categories.first().locator(':scope > .service-category-trigger')).toBeHidden();
  await expect(categories.first().locator(':scope > .service-picker')).toBeVisible();
  await expect(categories.nth(1).locator(':scope > .service-picker')).toBeVisible();
  await expect(page.locator('#servicePicker .service-add-button')).toHaveCount(16);
});
